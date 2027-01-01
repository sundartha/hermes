import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { meanColorOnPage } from "./farbe-im-browser.js";
import { CARD, CARD_OPEN, CONTACT, COPY, ENGLISH_CARD, FOCUSED_LINK, GERMAN_CARD, WAYS_TO_CLOSE_CARD, assertDimmedOnce, openCardWith } from "./kontakt-karte-im-browser.js";
import { CLIPBOARD_ALLOWED } from "./neue-seite-im-browser.js";
import { SKIP, account, json, notActivated, openWithNumber, startAccountSite, stopAccountSite, textIsShown, withTab } from "./neuer-kundenbereich-im-browser.js";

const HTTP_SERVER_ERROR = 500;
const SUBSCRIPTION_PATH = "/api/self-service/billing/subscription";
const SUBSCRIPTION_NOT_LOADED = "Wir konnten dein Abo nicht laden.";

const HELP = `document.querySelector('footer a[href^="mailto:"]')`;
const WRITE_TO_US = `[...document.querySelectorAll("a")].find((link) => link.checkVisibility() && link.innerText.trim() === "Schreib uns")`;
const SUBSCRIPTION_WINDOW = `[...document.querySelectorAll("dialog[open]")].find((dialog) => dialog.querySelector("h2").innerText.trim() === "Dein Abo")`;
const ADDRESS_IN_WINDOW = `[...${SUBSCRIPTION_WINDOW}.querySelectorAll("a")].find((link) => link.checkVisibility() && link.innerText.trim() === "${CONTACT}")`;
const LEFT_EDGE_OF_SUBSCRIPTION_WINDOW = `(() => {
  const { left, top, height } = ${SUBSCRIPTION_WINDOW}.getBoundingClientRect();
  return { left: left + scrollX, top: top + scrollY, width: 40, height };
})()`;

const SIZES = [
  { width: 402, height: 714 },
  { width: 820, height: 1106 },
  { width: 1440, height: 900 },
];
const LANGUAGES = [
  { lang: "de", help: "Hilfe", card: GERMAN_CARD },
  { lang: "en", help: "Help", card: ENGLISH_CARD },
];

const subscriptionFails = ({ url }) => {
  if (new URL(url).pathname !== SUBSCRIPTION_PATH) return null;
  const { status, type, body } = json(HTTP_SERVER_ERROR, { error: "internal" });
  return { status, headers: { "Content-Type": type }, body };
};

function withSubscriptionWindow(options, check) {
  return withTab({ answer: subscriptionFails, ...options }, async (tab) => {
    await tab.open("/app#abo");
    await tab.until(`Im Fenster „Dein Abo“ steht „${SUBSCRIPTION_NOT_LOADED}“`, textIsShown(SUBSCRIPTION_NOT_LOADED));
    await check(tab);
  });
}

describe("Kundenbereich: Jeder Verweis auf unsere Mailadresse öffnet die Karte „Schreib uns“", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const { lang, help, card } of LANGUAGES) {
    for (const size of SIZES) {
      test(`${size.width} × ${size.height} px: „${help}“ im Fuß öffnet die Karte ganz im Fenster und in der Sprache des Kunden`, () =>
        withTab({ size, lang }, async (tab) => {
          await openWithNumber(tab);
          await openCardWith(tab, help, HELP);
          assert.deepEqual(await tab.evaluate(CARD), card);
        }));
    }
  }

  test("Ist die Nummer gescheitert, öffnet „Schreib uns“ die Karte", () =>
    withTab({ reply: ({ language }) => account({ language, numberStatus: "failed" }) }, async (tab) => {
      await tab.open("/app");
      await tab.until("„Schreib uns“ steht da", `Boolean(${WRITE_TO_US})`);
      await openCardWith(tab, "Schreib uns", WRITE_TO_US);
      assert.deepEqual(await tab.evaluate(CARD), GERMAN_CARD);
    }));

  test("Ist das Konto nach dem Bezahlen noch nicht freigeschaltet, öffnet „Schreib uns“ die Karte", () =>
    withTab({ reply: notActivated }, async (tab) => {
      await tab.open("/app?sub=ok");
      await tab.until("„Schreib uns“ steht da", `Boolean(${WRITE_TO_US})`);
      await openCardWith(tab, "Schreib uns", WRITE_TO_US);
      assert.deepEqual(await tab.evaluate(CARD), GERMAN_CARD);
    }));

  for (const [way, close] of WAYS_TO_CLOSE_CARD) {
    test(`Liegt die Karte über dem Fenster „Dein Abo“, schließt „${way}“ nur die Karte, und der Fokus steht wieder auf der Adresse`, () =>
      withSubscriptionWindow({}, async (tab) => {
        await openCardWith(tab, CONTACT, ADDRESS_IN_WINDOW);
        await close(tab);
        await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
        assert.equal(await tab.evaluate(`Boolean(${SUBSCRIPTION_WINDOW})`), true, "Das Fenster „Dein Abo“ ist mit zugegangen");
        assert.equal(await tab.evaluate(FOCUSED_LINK), CONTACT);
      }));
  }

  test("Liegt die Karte über dem Fenster „Dein Abo“, ist auch dieses Fenster abgedunkelt", () =>
    withSubscriptionWindow({}, async (tab) => {
      await tab.settle();
      const strip = await tab.evaluate(LEFT_EDGE_OF_SUBSCRIPTION_WINDOW);
      const closed = await meanColorOnPage(tab, strip);
      await openCardWith(tab, CONTACT, ADDRESS_IN_WINDOW);
      await tab.settle();
      assertDimmedOnce(await meanColorOnPage(tab, strip), closed, "Fenster „Dein Abo“");
    }));

  test("„Adresse kopieren“ legt auch über dem Fenster „Dein Abo“ genau unsere Mailadresse in die Zwischenablage und sagt es", () =>
    withSubscriptionWindow({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await openCardWith(tab, CONTACT, ADDRESS_IN_WINDOW);
      await tab.clickOn("Adresse kopieren", COPY);
      await tab.until("Der Knopf meldet „Kopiert“", `${COPY}.innerText === "Kopiert"`);
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [CONTACT]);
    }));
});
