import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, clickByText, findChrome, NO_ANSWER, serveSite, startBrowser, whenScrollingRests } from "./neue-seite-im-browser.js";

const APP = "https://app.sundartha.com";
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const LAPTOP = Object.freeze({ width: 1440, height: 844 });
const HALF_WINDOW = Object.freeze({ width: 900, height: 1043 });
const PHONE = Object.freeze({ width: 390, height: 844, touch: true });
const SIZES = [LAPTOP, { width: 1093, height: 945 }, HALF_WINDOW, PHONE];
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

const PLACE_AT_REST = `(${whenScrollingRests})()`;
const EMPTY_NOTE = `{
  document.activeElement.blur();
  document.querySelector("#wuensche form").reset();
}`;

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
}

function emptyNoteTests(onEmptyNote) {
  for (const { name, status, message } of [
    { name: "Kommt der Wunsch bei uns nicht an", status: NOT_SENT, message: "Das hat nicht geklappt, dein Text ist aber noch da." },
    { name: "Bricht die Verbindung ab", status: NO_ANSWER, message: "Das hat nicht geklappt, dein Text ist aber noch da." },
    { name: "Lehnen wir die E-Mail-Adresse ab", status: INVALID, message: "Schau bitte noch einmal auf deine E-Mail-Adresse." },
    { name: "Kamen schon zu viele Wünsche", status: TOO_MANY, message: "Gerade können wir hier keine weiteren Wünsche annehmen." },
  ]) {
    onEmptyNote(`${name}, sagt der Zettel das, und der geschriebene Text bleibt stehen`, [status], async (tab, received) => {
      await writeWish(tab);
      await clickSendOnceSectionRests(tab);
      await untilNoteSays(tab, message);
      assert.deepEqual(received.map(({ wunsch }) => wunsch), [WISH]);
      assert.equal(await tab.evaluate(`${TEXT}.value`), WISH);
    });
  }

  onEmptyNote("Ohne Text geht nichts an uns", [SENT], async (tab, received) => {
    await clickSendOnceSectionRests(tab);
    await tab.settle();
    assert.deepEqual(received, []);
    assert.equal(await tab.evaluate(`document.activeElement === ${TEXT}`), true, "Das leere Textfeld wird nicht angesprungen");
  });

  onEmptyNote("Das Feld, das nur Spam-Programme ausfüllen, sieht kein Besucher und liest kein Vorleseprogramm vor", [], async (tab) => {
    const fields = (await tab.readAloud(`document.querySelector("#wuensche form")`)).filter(({ role }) => role === "textbox").map(({ name }) => name);
    assert.deepEqual(fields, ["Was fehlt noch? Was geht besser?", "Deine E-Mail, falls du eine Antwort möchtest"]);
    const isSeen = await tab.evaluate(`document.querySelector('#wuensche [name="website"]').checkVisibility({ visibilityProperty: true })`);
    assert.equal(isSeen, false, "Das Feld ist zu sehen");
  });

  onEmptyNote("Die Leertaste im Textfeld blättert die Seite nicht zum nächsten Abschnitt weiter", [], async (tab) => {
    await tab.evaluate(`document.getElementById("wuensche").scrollIntoView({ block: "start", behavior: "instant" })`);
    await tab.evaluate(`${TEXT}.focus({ preventScroll: true })`);
    const before = await tab.evaluate(PLACE_AT_REST);
    await tab.press("Space");
    assert.equal(await tab.evaluate(PLACE_AT_REST), before);
  });
}

describe("Startseite: Besucher schreiben uns, was sie sich von Hermes wünschen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function openHome({ answer, browserLanguage = "de-DE", ...size }) {
    const tab = await browser.openTab({ ...LAPTOP, ...size, browserLanguage, answer });
    await tab.open("/");
    const necessary = browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
    assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
    await tab.settle();
    return tab;
  }

  async function onHome(options, visit) {
    const tab = await openHome(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  let deskOfThisTest = wishDesk();
  const { onShared, describePages } = sharedPages((size) => openHome({ ...size, answer: (request) => deskOfThisTest.answer(request) }));

  const onEmptyNote = (name, answers, check) =>
    onShared(name, LAPTOP, async (tab) => {
      deskOfThisTest = wishDesk(...answers);
      await tab.evaluate(clickByText("#wuensche button", "Noch einen Wunsch schicken"));
      await tab.evaluate(EMPTY_NOTE);
      await check(tab, deskOfThisTest.received);
    });

  sendingTests(onHome);
  writingTests(onHome);
  emptyNoteTests(onEmptyNote);
  describePages();
});
