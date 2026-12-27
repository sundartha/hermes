import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import jsqr from "jsqr";
import { pictureOfArea } from "./lesbarkeit.js";
import {
  CALLER_HIDDEN, DESKTOP, IN_PAGE, NUMBER_SHOWN, PHONE, SKIP, WAITING_FOR_CALL, account, answerStateWith, clickLanguage, linkIsShown, openPage,
  signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const CALL_TARGET = "tel:+14155550123";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const NARROW = { width: 390, height: 844 };
const EXPIRED = "Deine Anmeldung ist abgelaufen";
const GENERATED_PICTURES = `[...document.images].filter(({ src }) => src.startsWith("data:")).length`;
const LONGEST_WAIT_MS = 5000;

const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const OPENER = `shownButton("Verbinden", { scope: shownCard() ?? document.createElement("aside") })`;
const WINDOW_AREA = `(() => {
  const { left, top, right, bottom } = document.querySelector("dialog[open]").getBoundingClientRect();
  const [from, down] = [Math.max(0, Math.ceil(left)), Math.max(0, Math.ceil(top))];
  return { left: from, top: down, width: Math.min(innerWidth, Math.floor(right)) - from, height: Math.min(innerHeight, Math.floor(bottom)) - down };
})()`;

async function withPhoneWindow({ handyFenster = WAITING_FOR_CALL, ...visitor }, check) {
  await withTab({ ...visitor, reply: ({ language }) => account({ language, handyFenster }) }, async (tab) => {
    await openPage(tab);
    await tab.until("In der Karte steht der Knopf „Verbinden“", inPage(`Boolean(${OPENER})`));
    await tab.evaluate(inPage(`${OPENER}.click()`));
    await tab.until("Das Fenster „Dein Handy“ ist offen", inPage("Boolean(openSheet())"));
    await check(tab);
  });
}

async function scanWindow(tab) {
  await tab.settle();
  const { pixels, width, height } = await pictureOfArea(tab, await tab.evaluate(WINDOW_AREA));
  return jsqr(Uint8ClampedArray.from(pixels.flat()), width, height)?.data ?? null;
}

async function scanUntilFound(tab) {
  const end = Date.now() + LONGEST_WAIT_MS;
  let scanned = await scanWindow(tab);
  while (scanned === null && Date.now() < end) scanned = await scanWindow(tab);
  return scanned;
}

async function spokenPictures(tab) {
  const nodes = await tab.readAloud(`document.querySelector("dialog[open]")`);
  return nodes.filter(({ role }) => role === "image" || role === "img").map(({ name }) => name);
}

describe("Neuer Kundenbereich /app: QR-Code zum Anrufen von Hermes", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-qr-code-"));
  after(stopAccountSite);

  for (const [situation, visitor] of [
    ["Am Rechner", { size: DESKTOP }],
    ["Am Rechner in einem schmalen Fenster", { size: NARROW }],
    ["Auf einem Tablet", { size: DESKTOP, userAgent: ANDROID_TABLET }],
    ["Am Rechner, nachdem die Nummer des Anrufers unterdrückt war,", { size: DESKTOP, handyFenster: CALLER_HIDDEN }],
  ]) {
    test(`${situation} ruft der Kunde Hermes an, indem er den QR-Code im Fenster scannt`, async () => {
      await withPhoneWindow(visitor, async (tab) => {
        await tab.until("Die Nummer von Hermes steht da", textIsShown(NUMBER_SHOWN));
        assert.equal(await scanUntilFound(tab), CALL_TARGET, "Der QR-Code im Fenster führt nicht zum Anruf bei Hermes (null: es ist keiner zu lesen)");
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
      });
    });
  }

  for (const [phone, userAgent] of [["iPhone", IPHONE], ["Android", ANDROID]]) {
    test(`${phone}: Neben dem Knopf zum Anrufen steht kein QR-Code`, async () => {
      await withPhoneWindow({ size: PHONE, userAgent }, async (tab) => {
        await tab.until("Der Knopf zum Anrufen steht da", linkIsShown(CALL_TARGET));
        assert.equal(await scanWindow(tab), null, "Am Handy steht ein QR-Code, den es selbst nicht scannen kann");
        assert.deepEqual(await spokenPictures(tab), []);
      });
    });
  }

  test("Läuft die Anmeldung ab, steht der QR-Code mit der Nummer auch nicht unsichtbar im Dokument", async () => {
    await withPhoneWindow({ size: DESKTOP }, async (tab) => {
      assert.equal(await scanUntilFound(tab), CALL_TARGET, "Im Fenster ist kein QR-Code zu lesen");
      assert.equal(await tab.evaluate(GENERATED_PICTURES), 1, "Der QR-Code ist nicht das einzige im Browser erzeugte Bild");
      answerStateWith(signedOut);
      await tab.until(`„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      assert.equal(await tab.evaluate(GENERATED_PICTURES), 0, "Der QR-Code steht ohne Anmeldung noch im Dokument");
    });
  });

  test("Ein Vorleseprogramm beschreibt den QR-Code in der Sprache der Seite", async () => {
    await withPhoneWindow({ size: DESKTOP }, async (tab) => {
      assert.equal(await scanUntilFound(tab), CALL_TARGET, "Im Fenster ist kein QR-Code zu lesen");
      const german = await spokenPictures(tab);
      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      await tab.until("Die englische Fassung steht", textIsShown("Call Hermes now."));
      const english = await spokenPictures(tab);
      assert.deepEqual([german.length, english.length], [1, 1], `Vorgelesen wird nicht genau ein Bild (deutsch: ${german}, englisch: ${english})`);
      assert.notEqual(german[0], "", "Der QR-Code hat keine Beschreibung");
      assert.notEqual(english[0], "", "Der QR-Code hat keine englische Beschreibung");
      assert.notEqual(german[0], english[0], "Die Beschreibung ist nicht übersetzt");
    });
  });
});
