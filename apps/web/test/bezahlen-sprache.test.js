import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ACCOUNT_PAGE,
  BUY,
  CONSENT,
  EMAIL,
  HALF_OFF_FOR_THREE_MONTHS,
  KASSE,
  NAME,
  PAYMENT_PAGE_AT_GATEWAY,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  buy,
  confirmedPurchases,
  discountedSession,
  fill,
  paymentPage,
  shownOrder,
  visibleControl,
} from "./bezahlseite.js";
import { CONNECT_TITLE, CONNECT_TITLE_EN } from "./neuer-kundenbereich-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";

const PAYMENT_PAGE = "/app/bezahlen";
const PAGE_WITH_LANGUAGE_BUTTONS = "/agb";
const CHOOSE_PLUS = visibleControl(/^(?:Plus wählen|Choose Plus)$/);
const VOUCHER_IS_REDEEMED = visibleControl(/^(?:Entfernen|Remove)$/);

const visit = paymentPage();

function assertOrderIn(lang, seen) {
  const buyButtons = seen.buttons.filter((label) => Object.values(BUY).includes(label));
  assert.deepEqual({ lang: seen.lang, buyButtons }, { lang, buyButtons: [BUY[lang]] }, "Die Bestellung steht in der falschen Sprache da");
}

async function reload(tab) {
  await tab.evaluate("void (window.beforeReload = true)");
  await tab.cdp("Page.reload");
  await tab.until("Die Seite ist neu geladen", `!window.beforeReload && document.readyState === "complete"`);
}

describe("Von der Startseite zur Bezahlseite in derselben Sprache", { skip: SKIP }, () => {
  for (const { what, browserLanguage, choice, lang } of [
    { what: "Englischer Browser, auf der Startseite DE gewählt", browserLanguage: "en-US", choice: "de", lang: "de" },
    { what: "Deutscher Browser, auf der Startseite EN gewählt", browserLanguage: "de-DE", choice: "en", lang: "en" },
    { what: "Deutscher Browser, nichts gewählt", browserLanguage: "de-DE", choice: null, lang: "de" },
    { what: "Englischer Browser, nichts gewählt", browserLanguage: "en-US", choice: null, lang: "en" },
  ]) {
    test(`${what}: Der Knopf für Plus führt zur Bestellung von Plus auf ${lang === "de" ? "Deutsch" : "Englisch"}`, () =>
      visit({ page: "/", browserLanguage, gatewayServesWebsite: true }, async ({ tab, orders }) => {
        if (choice) await chooseLanguage(tab, choice);
        await tab.evaluate(`void ${CHOOSE_PLUS}.click()`);
        await tab.until("Die Bezahlseite auf app.sundartha.com ist offen", `location.origin + location.pathname === "${PAYMENT_PAGE_AT_GATEWAY}"`);
        const seen = await shownOrder(tab);
        assertOrderIn(lang, seen);
        assert.match(seen.title, /\bPlus\b/, "Die Bestellung nennt den gewählten Tarif nicht");
        assert.deepEqual(orders, [{ method: "POST", body: { plan: "plus", sprache: lang } }]);
      }));
  }
});

describe("/app/bezahlen: Die Sprache aus der Adresse", { skip: SKIP }, () => {
  test("Wer in einem englischen Browser mit sprache=de kommt, liest und bestätigt die Zustimmung auf Deutsch", () =>
    visit({ search: "?tarif=starter&sprache=de", browserLanguage: "en-US" }, async ({ tab, orders, readyRequests }) => {
      assertOrderIn("de", await shownOrder(tab));
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab, "de");
      await confirmedPurchases(tab);
      assert.deepEqual(orders, [{ method: "POST", body: { plan: "starter", sprache: "de" } }], "Der Server liefert den Wortlaut der Zustimmung in einer anderen Sprache");
      assert.deepEqual(
        readyRequests,
        [{ method: "POST", body: { kasse: KASSE, email: EMAIL, sprache: "de", zustimmung: { fassung: CONSENT.fassung } } }],
        "Der Server hält die Zustimmung in einer anderen Sprache fest",
      );
    }));

  test("Wer in einem englischen Browser mit sprache=de zur Bezahlseite kam, sieht danach auch den Kundenbereich auf Deutsch", () =>
    visit({ search: "?tarif=starter&sprache=de", browserLanguage: "en-US" }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      answerWith({ subscription: RUNNING_SUBSCRIPTION });
      await tab.open(ACCOUNT_PAGE);
      await tab.until("Der Kundenbereich zeigt die Wahl des Assistenten", `["${CONNECT_TITLE}", "${CONNECT_TITLE_EN}"].some((title) => ${SHOWN}.text.includes(title))`);
      const { lang, text } = await tab.evaluate(SHOWN);
      assert.equal(lang, "de");
      assert.ok(text.includes(CONNECT_TITLE), `Der Kundenbereich ist nicht deutsch (gesehen: ${text})`);
    }));

  test("Wer nach dem Aufruf mit sprache=de selbst Englisch wählt, sieht die Bezahlseite auch nach dem Neuladen auf Englisch", () =>
    visit({ search: "?tarif=starter&sprache=de", browserLanguage: "en-US" }, async ({ tab }) => {
      await shownOrder(tab);
      await tab.open(PAGE_WITH_LANGUAGE_BUTTONS);
      await chooseLanguage(tab, "en");
      await tab.evaluate("history.back()");
      await tab.until("Die Bezahlseite ist wieder offen", `location.pathname.replace(/\\/$/, "") === "${PAYMENT_PAGE}" && document.readyState === "complete"`);
      await reload(tab);
      assertOrderIn("en", await shownOrder(tab));
    }));

  test("Wer früher Deutsch gewählt hat und jetzt mit sprache=en kommt, sieht und bestellt auf Englisch", () =>
    visit({ page: PAGE_WITH_LANGUAGE_BUTTONS, browserLanguage: "en-US" }, async ({ tab, orders }) => {
      await chooseLanguage(tab, "de");
      await tab.open(`${PAYMENT_PAGE}?tarif=plus&sprache=en`);
      assertOrderIn("en", await shownOrder(tab));
      assert.deepEqual(orders, [{ method: "POST", body: { plan: "plus", sprache: "en" } }]);
    }));

  test("Tarif und Gutschein bleiben in der Adresse, die Sprache verschwindet daraus, und der Gutschein wird eingelöst", () =>
    visit({ search: "?tarif=starter&gutschein=MIDAS&sprache=de", browserLanguage: "en-US", promotionCodes: { MIDAS: discountedSession(HALF_OFF_FOR_THREE_MONTHS) } }, async ({ tab }) => {
      await shownOrder(tab);
      await tab.until("Der Gutschein aus der Adresse ist eingelöst", `Boolean(${VOUCHER_IS_REDEEMED})`);
      assert.equal(await tab.evaluate("location.search"), "?tarif=starter&gutschein=MIDAS");
    }));

  test("Eine unbekannte Sprache in der Adresse zeigt einem englischen Browser die Bestellung auf Englisch, ohne Fehlermeldung", () =>
    visit({ search: "?tarif=plus&sprache=fr", browserLanguage: "en-US" }, async ({ tab }) => {
      const seen = await shownOrder(tab);
      assertOrderIn("en", seen);
      assert.deepEqual(seen.messages, []);
    }));

  test("Eine unbekannte Sprache in der Adresse ändert nichts an der früher gewählten Sprache, und es gibt keine Fehlermeldung", () =>
    visit({ page: PAGE_WITH_LANGUAGE_BUTTONS, browserLanguage: "en-US" }, async ({ tab }) => {
      await chooseLanguage(tab, "de");
      await tab.open(`${PAYMENT_PAGE}?tarif=plus&sprache=fr`);
      const seen = await shownOrder(tab);
      assertOrderIn("de", seen);
      assert.deepEqual(seen.messages, []);
    }));
});
