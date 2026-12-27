import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { ACCOUNT_PAGE, ANONYMOUS, HTTP, NOT_ACTIVATED, RETURN_URL, SKIP, assertMessageWithContact, atSignIn, checkoutReady, json } from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { accountPage, PENDING, EXPIRED, PAYMENT_ARRIVED, PAYMENT_RUNNING, PAYMENT_STILL_RUNNING, SETTLED, SIGNED_OUT, SEEN, isUsable, SIGN_IN_LINK, look, shownMessage, shownAccount, click, assertNoSecondPurchase } from "./neuer-kundenbereich-nach-kauf.js";

const KNOWN_PLANS = ["starter", "business"];
const CHECK_AGAIN = /^Noch einmal prüfen$/;
const ALREADY_PAID = json(HTTP.conflict, { error: "already_paid", rueckkehr: RETURN_URL });
const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;
const STAYS_ON_PAGE = Object.freeze({ status: 204 });

const ZEITGRENZE_MS = 120_000;
const NEXT_LOOK_AT_PAYMENT_MS = 4000;
const TIME_TO_ACT_ON_ITS_OWN_MS = 60_000;

const site = accountPage("neuer-kundenbereich-nach-kauf-abgemeldet-");
const comesBackFromPayment = (given, check) => site.comesBackFromPayment({ testuhr: true, ...given }, check);

describe("Kundenbereich nach dem Bezahlen: Bezahlt, aber noch nicht angemeldet (/app?sub=pending)", { skip: SKIP }, () => {
  test("Die Zahlung ist da, dazu „Noch einmal prüfen“, Anmelden und Kontakt. Es geht nicht von selbst zur Anmeldung, und nichts wird bestellt", { timeout: ZEITGRENZE_MS }, async () => {
    await comesBackFromPayment(SIGNED_OUT, async (opened) => {
      const { tab } = opened;
      await shownMessage(tab, PAYMENT_ARRIVED);
      await uhrVorstellen(tab, TIME_TO_ACT_ON_ITS_OWN_MS);
      const seen = await tab.evaluate(SEEN);
      assert.ok(await tab.evaluate(isUsable(CHECK_AGAIN)), "„Noch einmal prüfen“ fehlt");
      assert.ok(await tab.evaluate(SIGN_IN_LINK), `Der Weg zur Anmeldung fehlt (gesehen: ${seen.text})`);
      assertMessageWithContact(seen);
      assertNoSecondPurchase(seen, opened);
    });
  });

  for (const [search, plans] of [
    [PENDING, ["starter"]],
    ["?sub=pending&tarif=business", ["business"]],
    ["?sub=pending", KNOWN_PLANS],
    ["?sub=pending&tarif=unbekannt", KNOWN_PLANS],
  ]) {
    test(`„${search}“: „Noch einmal prüfen“ fragt mit ${plans.join(" oder ")}, und ist der Kauf fertig, geht der Browser auf die genannte Rückkehradresse`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ ...SIGNED_OUT, search, checkout: ALREADY_PAID }, async ({ tab, orders }) => {
        await shownMessage(tab, PAYMENT_ARRIVED);
        await click(tab, CHECK_AGAIN);
        await tab.until("Der Browser geht auf die Rückkehradresse", `location.href === ${JSON.stringify(RETURN_URL)}`);
        assert.equal(orders.length, 1);
        const [{ method, body }] = orders;
        assert.equal(method, "POST");
        assert.ok(plans.includes(body.plan), `Der Server nimmt nur bekannte Tarife an, bekommen hat er „${body.plan}“`);
        assert.equal(body.sprache, "de");
      });
    });
  }

  for (const [what, checkout] of [
    ["eine neue Kasse", checkoutReady()],
    ["401", ANONYMOUS],
    ["subscription_exists", json(HTTP.conflict, { error: "subscription_exists", zustand: null })],
    ["429", json(HTTP.tooMany, { error: "too_many_requests" })],
    ["502", json(HTTP.badGateway, { error: "billing_unavailable" })],
    ["keine Antwort", NO_ANSWER],
  ]) {
    test(`„Noch einmal prüfen“ bringt ${what}: Die Seite sagt, dass es nichts Neues gibt, verkauft nichts, und der Knopf geht weiter`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ ...SIGNED_OUT, checkout }, async (opened) => {
        const { tab, orders, answerWith } = opened;
        await shownMessage(tab, PAYMENT_ARRIVED);
        await click(tab, CHECK_AGAIN);
        const seen = await look(tab, "„Noch nichts Neues“ steht da, und der Knopf ist wieder frei", `/noch nichts neues/i.test(${SEEN}.text) && ${isUsable(CHECK_AGAIN)}`);
        assert.match(seen.text, PAYMENT_ARRIVED);
        assert.ok(await tab.evaluate(SIGN_IN_LINK), "Der Weg zur Anmeldung fehlt");
        assertMessageWithContact(seen);
        assert.equal(orders.length, 1);
        assertNoSecondPurchase(seen, { tab, orders: [] });
        assert.deepEqual(tab.foreign, [], "Die Seite lädt Stripe, obwohl hier nicht bezahlt wird");

        answerWith({ checkout: ALREADY_PAID });
        await click(tab, CHECK_AGAIN);
        await tab.until("Der Browser geht auf die Rückkehradresse", `location.href === ${JSON.stringify(RETURN_URL)}`);
      });
    });
  }

  describe("Mit „Zurück“ kommt die Seite nach „Noch einmal prüfen“ aus dem Zwischenspeicher", () => {
    async function leaveViaCheckAgain(tab) {
      await shownMessage(tab, PAYMENT_ARRIVED);
      await click(tab, CHECK_AGAIN);
      await tab.ruhe();
      assert.ok(tab.requests.includes(RETURN_URL), "Der Browser geht nicht auf die Rückkehradresse");
    }
    const given = { ...SIGNED_OUT, checkout: ALREADY_PAID, returnPage: STAYS_ON_PAGE };

    test("Der Knopf ist wieder bedienbar und prüft noch einmal", { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment(given, async ({ tab, orders }) => {
        await leaveViaCheckAgain(tab);
        await tab.evaluate(RESTORED_FROM_CACHE);
        await tab.until("„Noch einmal prüfen“ ist wieder bedienbar", isUsable(CHECK_AGAIN));
        await click(tab, CHECK_AGAIN);
        await tab.ruhe();
        assert.deepEqual(orders.map(({ method }) => method), ["POST", "POST"], "Der zweite Klick prüft nicht genau noch einmal");
      });
    });

    test("Ist der Kunde inzwischen angemeldet und das Abo aktiv, steht der Kundenbereich ohne Neuladen da", { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment(given, async ({ tab, answerWith }) => {
        await leaveViaCheckAgain(tab);
        answerWith(SETTLED);
        await tab.evaluate(RESTORED_FROM_CACHE);
        await shownAccount(tab);
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  });
});

describe("Kundenbereich nach dem Bezahlen: Der Kunde meldet sich an, während die Zahlung noch läuft", { skip: SKIP }, () => {
  const STILL_WAITING = { state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING };
  const SIGN_IN = `[...document.querySelectorAll("a[href]")].find((link) => link.checkVisibility() && new URL(link.href).pathname === "/auth/login")`;

  for (const [what, given, reachSignIn] of [
    ["Er kommt abgemeldet vom Bezahlen zurück", SIGNED_OUT, ({ tab }) => shownMessage(tab, PAYMENT_ARRIVED)],
    ["Seine Anmeldung läuft ab, während die Seite wartet", STILL_WAITING, async ({ tab, answerWith }) => {
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      answerWith(SIGNED_OUT);
      await uhrVorstellen(tab, NEXT_LOOK_AT_PAYMENT_MS);
      await look(tab, "„Deine Anmeldung ist abgelaufen“ steht da", `${EXPIRED}.test(${SEEN}.text)`);
    }],
  ]) {
    test(`${what}: Nach „Anmelden“ sagt /app, dass die Zahlung noch läuft, statt ihn zu einem zweiten Kauf zu schicken`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment(given, async (opened) => {
        const { tab, answerWith } = opened;
        await reachSignIn(opened);
        await tab.clickOn("„Anmelden“", SIGN_IN);
        await atSignIn(tab);
        answerWith(STILL_WAITING);
        await tab.open(ACCOUNT_PAGE);
        await shownMessage(tab, PAYMENT_STILL_RUNNING);
        await uhrVorstellen(tab, TIME_TO_ACT_ON_ITS_OWN_MS);
        assertNoSecondPurchase(await tab.evaluate(SEEN), opened);
      });
    });
  }
});
