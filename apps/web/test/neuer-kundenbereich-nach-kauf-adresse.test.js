import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ACCOUNT_PAGE, NOT_ACTIVATED, SKIP } from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { LEAVE_TAB, NUMBER_SHOWN, RETURN_TO_TAB, assertTranslated, cardSays, clickLanguage } from "./neuer-kundenbereich-im-browser.js";
import { accountPage, PENDING, LONG_ENOUGH_FOR_A_REQUEST_MS, PAYMENT_ARRIVED, PAYMENT_STILL_RUNNING, NO_SUBSCRIPTION, customer, SERVER_ERROR, billingStatus, PAYMENT_RUNNING, SUBSCRIPTION_ENDED, SETTLED, SIGNED_OUT, SEEN, EVERYTHING_SHOWN, messageSays, isUsable, look, shownMessage, shownAccount, click, pause, leaveAndReturn, assertNoSecondPurchase } from "./neuer-kundenbereich-nach-kauf.js";

const PAGE_BEFORE = "/impressum";
const TRY_AGAIN = /^Noch einmal versuchen$/;
const PAYMENT_DUE = "Zahlung offen";

const { visit, comesBackFromPayment } = accountPage("neuer-kundenbereich-nach-kauf-adresse-");

const VIEWS_AFTER_PAYMENT = [
  { what: "Bezahlt, noch nicht angemeldet", given: SIGNED_OUT, says: PAYMENT_ARRIVED },
  { what: "Zahlung läuft noch", given: { state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, says: PAYMENT_STILL_RUNNING },
  { what: "Abo beendet", given: { state: NOT_ACTIVATED, billingStatus: SUBSCRIPTION_ENDED }, says: NO_SUBSCRIPTION },
];

describe("Kundenbereich nach dem Bezahlen: Was für alle Zustände gilt (/app?sub=pending)", { skip: SKIP }, () => {
  for (const { what, given, says } of VIEWS_AFTER_PAYMENT) {
    test(`${what}: Kehrt der Kunde in den Tab zurück und das Abo ist inzwischen aktiv, steht der Kundenbereich ohne Neuladen da, auch wenn er kurz vorher schon einmal da war`, async () => {
      await comesBackFromPayment(given, async ({ tab, answerWith }) => {
        await shownMessage(tab, says);
        await leaveAndReturn(tab);
        await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
        await shownMessage(tab, says);
        await tab.evaluate(LEAVE_TAB);
        answerWith(SETTLED);
        await tab.evaluate(RETURN_TO_TAB);
        await shownAccount(tab);
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });

    test(`${what}: „EN“ übersetzt die Meldung, und der Kunde bleibt auf der Seite`, async () => {
      await comesBackFromPayment(given, async (opened) => {
        const { tab } = opened;
        await shownMessage(tab, says);
        const german = await tab.evaluate(EVERYTHING_SHOWN);
        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        await tab.until("Die Meldung steht auf Englisch da", messageSays(/payment|subscription/i));
        await pause(LONG_ENOUGH_FOR_A_REQUEST_MS);
        assertTranslated(await tab.evaluate(EVERYTHING_SHOWN), german, ["kontakt@sundartha.com"]);
        const seen = await tab.evaluate(SEEN);
        assert.ok(await tab.evaluate(messageSays(/payment|subscription/i)), `Die Meldung ist wieder verschwunden (gesehen: ${seen.text})`);
        assertNoSecondPurchase(seen, opened);
      });
    });
  }

  for (const [what, broken] of [
    ["Konto und Zahlung antworten mit 500", { state: SERVER_ERROR, billingStatus: SERVER_ERROR }],
    ["Konto und Zahlung antworten nicht", { state: NO_ANSWER, billingStatus: NO_ANSWER }],
    ["Konto noch nicht freigeschaltet, der Stand der Zahlung antwortet mit 500", { state: NOT_ACTIVATED, billingStatus: SERVER_ERROR }],
  ]) {
    test(`${what}: Die Seite behauptet nichts über die Zahlung und schickt nicht zum Kauf, und „Noch einmal versuchen“ zeigt den richtigen Stand`, async () => {
      await comesBackFromPayment(broken, async (opened) => {
        const { tab, answerWith } = opened;
        const seen = await look(tab, "„Noch einmal versuchen“ steht da", isUsable(TRY_AGAIN));
        assert.doesNotMatch(seen.text, /Zahlung ist da|Zahlung läuft noch|kein laufendes Abo/i);
        assertNoSecondPurchase(seen, opened);
        answerWith({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING });
        await click(tab, TRY_AGAIN);
        assertNoSecondPurchase(await shownMessage(tab, PAYMENT_STILL_RUNNING), opened);
      });
    });
  }
});

describe("Kundenbereich nach dem Bezahlen: „sub“ und „tarif“ verschwinden aus der Adresse, sobald das Abo aktiv ist", { skip: SKIP }, () => {
  const ADDRESS_IS_CLEAN = `location.pathname.replace(/\\/$/, "") === "${ACCOUNT_PAGE}" && location.search === ""`;

  for (const search of ["?sub=ok&tarif=business", PENDING]) {
    test(`${ACCOUNT_PAGE}${search}: Der Kundenbereich steht unter /app, und „Zurück“ führt auf die Seite davor`, async () => {
      await visit({ page: PAGE_BEFORE, ...SETTLED }, async ({ tab }) => {
        await tab.open(`${ACCOUNT_PAGE}${search}`);
        await shownAccount(tab);
        await tab.until("Die Adresse ist /app ohne „sub“ und „tarif“", ADDRESS_IS_CLEAN);
        await tab.back(PAGE_BEFORE);
      });
    });
  }

  test("Auch wenn die Nummer noch eingerichtet wird: Die Seite sagt es, die Adresse ist /app", async () => {
    await comesBackFromPayment({ ...SETTLED, state: customer({ numberStatus: "provisioning" }) }, async ({ tab }) => {
      await tab.until("In der Karte steht, dass die Nummer eingerichtet wird", cardSays("eingerichtet"));
      await tab.until("Die Adresse ist /app ohne „sub“ und „tarif“", ADDRESS_IS_CLEAN);
    });
  });

  test("Solange die Zahlung läuft, bleibt die Adresse: Nach dem Neuladen steht wieder „Die Zahlung läuft noch“ da", async () => {
    await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async (opened) => {
      await shownMessage(opened.tab, PAYMENT_STILL_RUNNING);
      await opened.tab.reload();
      assertNoSecondPurchase(await shownMessage(opened.tab, PAYMENT_STILL_RUNNING), opened);
    });
  });

  test("Ist Monate später eine Zahlung offen, zeigt dieselbe Seite nach dem Neuladen den Kundenbereich mit „Zahlung offen“ statt „Die Zahlung läuft noch“", async () => {
    await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      answerWith(SETTLED);
      await shownAccount(tab);
      answerWith({ state: customer({ zustand: "zahlung_offen" }), billingStatus: billingStatus("zahlung_offen", "active") });
      await tab.reload();
      const { text } = await look(tab, `In der Karte steht „${PAYMENT_DUE}“`, cardSays(PAYMENT_DUE));
      assert.ok(text.includes(NUMBER_SHOWN), "Die Nummer fehlt");
      assert.doesNotMatch(text, /Zahlung läuft noch/i);
    });
  });
});

describe("Kundenbereich: Die frühere Seite /app/nummer aus offenen Tabs und alten Lesezeichen", { skip: SKIP }, () => {
  const FORMER_PAGE = "/app/nummer";

  test(`${FORMER_PAGE}${PENDING}: Die Zahlung läuft noch. Wird sie fertig, steht der Kundenbereich ohne Neuladen da`, async () => {
    await visit({ page: FORMER_PAGE, search: PENDING, state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, orders, answerWith }) => {
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      assert.deepEqual(orders, [], "Schon das Öffnen legt eine neue Bestellung an");
      answerWith(SETTLED);
      await shownAccount(tab);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  for (const search of ["", "?sub=ok&tarif=starter"]) {
    test(`${FORMER_PAGE}${search} mit aktivem Abo: Der Kundenbereich steht da`, async () => {
      await visit({ page: FORMER_PAGE, search, ...SETTLED }, async ({ tab }) => {
        await shownAccount(tab);
      });
    });
  }
});
