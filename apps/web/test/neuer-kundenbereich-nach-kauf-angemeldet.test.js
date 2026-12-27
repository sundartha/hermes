import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { NOT_ACTIVATED, SKIP, assertMessageWithContact } from "./bezahlseite.js";
import { ANSWERS, NUMBER_SHOWN } from "./neuer-kundenbereich-im-browser.js";
import { accountPage, ZEITGRENZE_MS, NEXT_LOOK_AT_PAYMENT_MS, PAYMENT_STILL_RUNNING, NO_SUBSCRIPTION, EXPIRED, customer, SERVER_ERROR, billingStatus, PAYMENT_RUNNING, SUBSCRIPTION_ENDED, SETTLED, SIGNED_OUT, SEEN, SIGN_IN_LINK, look, shownMessage, shownAccount, leaveAndReturn, assertNoSecondPurchase } from "./neuer-kundenbereich-nach-kauf.js";

const site = accountPage("neuer-kundenbereich-nach-kauf-angemeldet-");
const comesBackFromPayment = (given, check) => site.comesBackFromPayment({ testuhr: true, ...given }, check);

const WAITING_ACCOUNTS = [
  ["Konto noch nicht freigeschaltet", NOT_ACTIVATED],
  ["Konto freigeschaltet, noch keine Nummer", customer({ zustand: "zahlung_offen", numberStatus: "none" })],
  ["Konto freigeschaltet, Nummer schon da", customer({ zustand: "zahlung_offen" })],
];
const ENDED_ACCOUNTS = [
  ["Konto nicht freigeschaltet", NOT_ACTIVATED],
  ["Konto freigeschaltet, keine Nummer", customer({ zustand: "beendet", numberStatus: "none" })],
  ["Konto freigeschaltet, Nummer noch da", customer({ zustand: "beendet" })],
];

function failsOnceThenSettled() {
  const given = [];
  return {
    given,
    answers: {
      state(language) {
        const isDown = given.length === 0;
        given.push(isDown ? "Ausfall" : "Zahlung fertig");
        return isDown ? SERVER_ERROR : SETTLED.state(language);
      },
      billingStatus: SETTLED.billingStatus,
    },
  };
}

async function accountAfterOneFailure({ tab, answerWith }, messageUntilThen) {
  const server = failsOnceThenSettled();
  answerWith(server.answers);
  await uhrVorstellen(tab, NEXT_LOOK_AT_PAYMENT_MS);
  assert.deepEqual(server.given, ["Ausfall"], "Die Seite fragt nach 4 Sekunden nicht genau einmal nach");
  await shownMessage(tab, messageUntilThen);
  await uhrVorstellen(tab, NEXT_LOOK_AT_PAYMENT_MS);
  assert.deepEqual(server.given, ["Ausfall", "Zahlung fertig"], "Die Seite fragt 4 Sekunden nach dem Ausfall nicht genau noch einmal nach");
  return shownAccount(tab);
}

describe("Kundenbereich nach dem Bezahlen: Angemeldet, die Zahlung läuft noch (/app?sub=pending)", { skip: SKIP }, () => {
  for (const [what, state] of WAITING_ACCOUNTS) {
    test(`${what}: Die Seite sagt „Die Zahlung läuft noch. Bitte buch nicht noch einmal.“, schickt nicht zum Kauf und verspricht nicht, dass Hermes rangeht`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ state, billingStatus: PAYMENT_RUNNING }, async (opened) => {
        const seen = await shownMessage(opened.tab, PAYMENT_STILL_RUNNING);
        assertNoSecondPurchase(seen, opened);
        assert.ok(!seen.text.includes(ANSWERS), `Während die Zahlung läuft, steht „${ANSWERS}“ da`);
        assertMessageWithContact(seen);
      });
    });

    test(`${what}: Wird die Zahlung fertig, steht der Kundenbereich ohne Neuladen da, auch wenn der Server zwischendurch einmal ausfällt`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ state, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
        await shownMessage(tab, PAYMENT_STILL_RUNNING);
        const { text } = await accountAfterOneFailure({ tab, answerWith }, PAYMENT_STILL_RUNNING);
        assert.doesNotMatch(text, /Zahlung läuft noch/i, "Neben der Nummer steht noch, dass die Zahlung läuft");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }

  for (const zustand of ["ohne_abo", "aktiv", null]) {
    test(`Nennt der Server den Stand „${zustand}“, das Konto ist aber noch nicht freigeschaltet: Es bleibt bei „Die Zahlung läuft noch“`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: billingStatus(zustand) }, async (opened) => {
        assertNoSecondPurchase(await shownMessage(opened.tab, PAYMENT_STILL_RUNNING), opened);
      });
    });
  }

  test("Läuft die Anmeldung ab, während die Seite wartet, sagt sie das, statt eine vielleicht gescheiterte Zahlung zu bestätigen", { timeout: ZEITGRENZE_MS }, async () => {
    await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async (opened) => {
      const { tab, answerWith } = opened;
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      answerWith(SIGNED_OUT);
      await uhrVorstellen(tab, NEXT_LOOK_AT_PAYMENT_MS);
      const seen = await look(tab, "„Deine Anmeldung ist abgelaufen“ steht da", `${EXPIRED}.test(${SEEN}.text)`);
      assert.doesNotMatch(seen.text, /Zahlung ist da|Zahlung läuft noch/i);
      assert.ok(await tab.evaluate(SIGN_IN_LINK), "Der Weg zur Anmeldung fehlt");
      assertNoSecondPurchase(seen, opened);
    });
  });

  test("Kommt der Stand der Zahlung von einer früheren Rückkehr verspätet an, verdrängt er den inzwischen gezeigten Kundenbereich nicht", { timeout: ZEITGRENZE_MS }, async () => {
    await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      const late = Promise.withResolvers();
      let asked = false;
      answerWith({
        billingStatus() {
          asked = true;
          return late.promise;
        },
      });
      try {
        await leaveAndReturn(tab);
        await tab.ruhe();
        assert.ok(asked, "Die Seite fragt bei der Rückkehr nicht nach dem Stand der Zahlung");
        answerWith(SETTLED);
        await leaveAndReturn(tab);
        await shownAccount(tab);
      } finally {
        late.resolve(PAYMENT_RUNNING);
      }
      await tab.ruhe();
      const { text } = await tab.evaluate(SEEN);
      assert.ok(text.includes(NUMBER_SHOWN), `Die verspätete Antwort hat den Kundenbereich verdrängt (gesehen: ${text})`);
      assert.doesNotMatch(text, /Zahlung läuft noch/i);
    });
  });
});

describe("Kundenbereich nach dem Bezahlen: Der Server kennt das Abo nur als beendet (/app?sub=pending)", { skip: SKIP }, () => {
  for (const [what, state] of ENDED_ACCOUNTS) {
    test(`${what}: Die Seite sieht gerade kein laufendes Abo, bittet, nicht noch einmal zu buchen, nennt den Kontakt und schickt nie zum Kauf`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ state, billingStatus: SUBSCRIPTION_ENDED }, async (opened) => {
        const seen = await shownMessage(opened.tab, NO_SUBSCRIPTION);
        assert.doesNotMatch(seen.text, /Zahlung läuft noch/i, "Die Seite behauptet eine laufende Zahlung, obwohl das Abo beendet ist");
        assertMessageWithContact(seen);
        assertNoSecondPurchase(seen, opened);
      });
    });

    test(`${what}: Wird die Zahlung doch fertig, steht der Kundenbereich ohne Neuladen da, auch wenn der Server zwischendurch einmal ausfällt`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesBackFromPayment({ state, billingStatus: SUBSCRIPTION_ENDED }, async ({ tab, answerWith }) => {
        await shownMessage(tab, NO_SUBSCRIPTION);
        const { text } = await accountAfterOneFailure({ tab, answerWith }, NO_SUBSCRIPTION);
        assert.doesNotMatch(text, /kein laufendes Abo/i, "Neben der Nummer steht noch, dass es kein Abo gibt");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }

  test("Endet das Abo, während die Seite auf die Zahlung wartet, sagt sie nicht weiter „Die Zahlung läuft noch“", { timeout: ZEITGRENZE_MS }, async () => {
    await comesBackFromPayment({ state: NOT_ACTIVATED, billingStatus: PAYMENT_RUNNING }, async ({ tab, answerWith }) => {
      await shownMessage(tab, PAYMENT_STILL_RUNNING);
      answerWith({ billingStatus: SUBSCRIPTION_ENDED });
      await uhrVorstellen(tab, NEXT_LOOK_AT_PAYMENT_MS);
      assert.doesNotMatch((await shownMessage(tab, NO_SUBSCRIPTION)).text, /Zahlung läuft noch/i);
    });
  });
});
