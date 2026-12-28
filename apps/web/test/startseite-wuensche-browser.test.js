import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, NO_ANSWER, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const APP = "https://app.sundartha.com";
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const LAPTOP = Object.freeze({ width: 1440, height: 844 });
const HALF_WINDOW = Object.freeze({ width: 900, height: 1043 });
const PHONE = Object.freeze({ width: 390, height: 844, touch: true });
const SIZES = [LAPTOP, HALF_WINDOW, PHONE];
const HALF = 2;
const SENT = 204;
const INVALID = 400;
const TOO_MANY = 429;
const NOT_SENT = 503;
const WISH = "Hermes soll auch SMS schreiben.";
const NOTE = `document.querySelector("#wuensche form").parentElement`;
const TEXT = `document.getElementById("wunsch-text")`;
const EMAIL = `document.getElementById("wunsch-email")`;
const SEND = `document.querySelector("#wuensche form button")`;

function wishDesk(...answers) {
  const received = [];
  const answer = ({ url, method, postData }) => {
    if (method !== "POST" || url !== `${APP}/api/wunsch`) return null;
    received.push(Object.fromEntries(new URLSearchParams(postData)));
    const status = answers.shift();
    return status === NO_ANSWER ? NO_ANSWER : { status, headers: { "Access-Control-Allow-Origin": "*" }, body: "" };
  };
  return { received, answer };
}

const untilNoteSays = (tab, words) => tab.until(`Auf dem Zettel steht „${words}“`, `${NOTE}.innerText.includes(${JSON.stringify(words)})`);

async function writeWish(tab, { wish = WISH, email = "" } = {}) {
  await tab.evaluate(`${TEXT}.focus()`);
  await tab.type(wish);
  await tab.press("Tab");
  if (email) await tab.type(email);
}

async function clickSendOnceSectionRests(tab) {
  await tab.evaluate(`document.getElementById("wuensche").scrollIntoView({ block: "start", behavior: "instant" })`);
  await tab.settle();
  const { left, top, width, height } = await tab.evaluate(`${SEND}.getBoundingClientRect().toJSON()`);
  await tab.clickAt(left + width / HALF, top + height / HALF);
}

function sendingTests(onHome) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Wer seinen Wunsch abschickt, liest auf dem Zettel den Dank, und der Wunsch kommt mit E-Mail und Sprache bei uns an`, () => {
      const desk = wishDesk(SENT);
      return onHome({ ...size, answer: desk.answer }, async (tab) => {
        await writeWish(tab, { email: "kundin@beispiel.de" });
        await clickSendOnceSectionRests(tab);
        await untilNoteSays(tab, "Notiert. Danke dir!");
        assert.deepEqual(desk.received, [{ wunsch: WISH, email: "kundin@beispiel.de", website: "", sprache: "de" }]);
        await assertClean(tab, { erlaubt: [`${APP}/api/cookie-consent`] });
      });
    });
  }

  test("Auf Englisch dankt der Zettel auf Englisch, und der Wunsch kommt auch ohne E-Mail an", () => {
    const desk = wishDesk(SENT);
    return onHome({ browserLanguage: "en-US", answer: desk.answer }, async (tab) => {
      await writeWish(tab, { wish: "Please add text messages." });
      await clickSendOnceSectionRests(tab);
      await untilNoteSays(tab, "Noted. Thank you!");
      assert.deepEqual(desk.received, [{ wunsch: "Please add text messages.", email: "", website: "", sprache: "en" }]);
    });
  });

  for (const { name, status, message } of [
    { name: "Kommt der Wunsch bei uns nicht an", status: NOT_SENT, message: "Das hat nicht geklappt, dein Text ist aber noch da." },
    { name: "Bricht die Verbindung ab", status: NO_ANSWER, message: "Das hat nicht geklappt, dein Text ist aber noch da." },
    { name: "Lehnen wir die E-Mail-Adresse ab", status: INVALID, message: "Schau bitte noch einmal auf deine E-Mail-Adresse." },
    { name: "Kamen schon zu viele Wünsche", status: TOO_MANY, message: "Gerade können wir hier keine weiteren Wünsche annehmen." },
  ]) {
    test(`${name}, sagt der Zettel das, und der geschriebene Text bleibt stehen`, () =>
      onHome({ answer: wishDesk(status).answer }, async (tab) => {
        await writeWish(tab);
        await clickSendOnceSectionRests(tab);
        await untilNoteSays(tab, message);
        assert.equal(await tab.evaluate(`${TEXT}.value`), WISH);
      }));
  }
}

function writingTests(onHome) {
  test("Mit der Tastatur allein geht es vom Text über die E-Mail zum Knopf, und nach einem Fehler schickt die Leertaste gleich noch einmal ab", () => {
    const desk = wishDesk(NOT_SENT, SENT);
    return onHome({ answer: desk.answer }, async (tab) => {
      await writeWish(tab, { email: "kundin@beispiel.de" });
      assert.equal(await tab.evaluate(`document.activeElement === ${EMAIL}`), true, "Tab führt vom Text nicht zur E-Mail");
      await tab.press("Tab");
      await tab.press("Space");
      await untilNoteSays(tab, "Das hat nicht geklappt");
      await tab.press("Space");
      await untilNoteSays(tab, "Notiert. Danke dir!");
      assert.deepEqual(desk.received.map(({ wunsch }) => wunsch), [WISH, WISH]);
    });
  });

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Die Leertaste im Textfeld blättert die Seite nicht zum nächsten Abschnitt weiter`, () =>
      onHome({ ...size, answer: () => null }, async (tab) => {
        await tab.evaluate(`document.getElementById("wuensche").scrollIntoView({ block: "start", behavior: "instant" })`);
        await tab.evaluate(`${TEXT}.focus({ preventScroll: true })`);
        await tab.settle();
        const before = await tab.evaluate("scrollY");
        await tab.press("Space");
        await tab.settle();
        assert.equal(await tab.evaluate("scrollY"), before);
      }));
  }

  test("Nach dem Dank lässt sich gleich ein zweiter Wunsch auf einen leeren Zettel schreiben", () => {
    const desk = wishDesk(SENT, SENT);
    return onHome({ answer: desk.answer }, async (tab) => {
      await writeWish(tab);
      await clickSendOnceSectionRests(tab);
      await untilNoteSays(tab, "Notiert. Danke dir!");
      assert.ok(await tab.evaluate(clickByText("#wuensche button", "Noch einen Wunsch schicken")), "Der Zettel hat keinen Knopf „Noch einen Wunsch schicken“");
      await writeWish(tab, { wish: "Und Termine eintragen." });
      await clickSendOnceSectionRests(tab);
      await untilNoteSays(tab, "Notiert. Danke dir!");
      assert.deepEqual(desk.received.map(({ wunsch }) => wunsch), [WISH, "Und Termine eintragen."]);
    });
  });

  test("Ohne Text geht nichts an uns", () => {
    const desk = wishDesk(SENT);
    return onHome({ answer: desk.answer }, async (tab) => {
      await clickSendOnceSectionRests(tab);
      await tab.settle();
      assert.deepEqual(desk.received, []);
      assert.equal(await tab.evaluate(`document.activeElement === ${TEXT}`), true, "Das leere Textfeld wird nicht angesprungen");
    });
  });

  test("Das Feld, das nur Spam-Programme ausfüllen, sieht kein Besucher und liest kein Vorleseprogramm vor", () =>
    onHome({ answer: () => null }, async (tab) => {
      const fields = (await tab.readAloud(`document.querySelector("#wuensche form")`)).filter(({ role }) => role === "textbox").map(({ name }) => name);
      assert.deepEqual(fields, ["Was fehlt dir an Hermes noch? Was können wir besser machen?", "Deine E-Mail, falls du eine Antwort möchtest"]);
      const isSeen = await tab.evaluate(`document.querySelector('#wuensche [name="website"]').checkVisibility({ visibilityProperty: true })`);
      assert.equal(isSeen, false, "Das Feld ist zu sehen");
    }));
}

describe("Startseite: Besucher schreiben uns, was sie sich von Hermes wünschen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-wuensche-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onHome({ answer, browserLanguage = "de-DE", ...size }, visit) {
    const tab = await browser.openTab({ ...LAPTOP, ...size, browserLanguage, answer });
    try {
      await tab.open("/");
      const necessary = browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
      await tab.settle();
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  sendingTests(onHome);
  writingTests(onHome);
});
