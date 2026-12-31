import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  EMAIL,
  HALF_OFF_FOR_THREE_MONTHS,
  NAME,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  buy,
  confirmedPurchases,
  discountedSession,
  fill,
  paymentPage,
  sessionOf,
  shownOrder,
} from "./bezahlseite.js";
import { TAX_READY, amount, changeAtStripe, seenByStripe } from "./stripe-attrappe.js";

const HALF_OFF_FOR_THREE_MONTHS_EN = {
  first: { month: amount("€2.55"), setup: amount("€2.22"), today: amount("€4.77") },
  off: { month: amount("€2.56"), setup: amount("€0.00"), today: amount("€2.56") },
  next: amount("€2.55"),
  recurring: { type: "repeating", durationInMonths: 3 },
  regular: STARTER_EN,
};
const FIRST_MONTH_FREE = {
  first: { month: amount("0,00 €"), setup: amount("2,22 €"), today: amount("2,22 €") },
  off: { month: amount("5,11 €"), setup: amount("0,00 €"), today: amount("5,11 €") },
  next: amount("5,11 €"),
  recurring: null,
};
const THREE_MONTHS_FREE = { ...FIRST_MONTH_FREE, next: amount("0,00 €"), recurring: { type: "repeating", durationInMonths: 3 } };
const FIVE_EUROS_OFF_FOREVER = {
  first: { month: amount("1,63 €"), setup: amount("0,70 €"), today: amount("2,33 €") },
  off: { month: amount("3,48 €"), setup: amount("1,52 €"), today: amount("5,00 €") },
  next: amount("0,11 €"),
  recurring: { type: "forever" },
};
const HALF_OFF_THEN_DEARER = {
  ...HALF_OFF_FOR_THREE_MONTHS,
  off: { month: amount("3,56 €"), setup: amount("0,00 €"), today: amount("3,56 €") },
  regular: { month: amount("6,11 €"), setup: amount("2,22 €"), today: amount("8,33 €") },
};

const visit = paymentPage();
const isSentence = (row) => row.startsWith("Hermes ");

function orderIn({ amounts }) {
  const rows = amounts.map(({ row }) => row);
  return { card: rows.filter((row) => !isSentence(row)), sentence: rows.find(isSentence) };
}

describe("/app/bezahlen: Mit Rabatt nennt die Bestellung den Preis des ersten Monats und den Preis danach", { skip: SKIP }, () => {
  for (const { what, browserLanguage, discount, card, says, neverSays } of [
    {
      what: "50 % für 3 Monate, Deutsch",
      browserLanguage: "de-DE",
      discount: HALF_OFF_FOR_THREE_MONTHS,
      card: ["Erster Monat 2,55 €", "Ab dem 4. Monat 5,11 €", "Setup-Gebühr, einmalig 2,22 €", "Heute 4,77 €"],
      says: [/2,55 € im ersten Monat/, /Rabatt[^.]*\b3 Monate/, /ab dem 4\. Monat 5,11 € im Monat/i, /2,22 € Setup/, /Heute 4,77 €/, /verlängert sich jeden Monat/i, /monatlich kündbar/i],
      neverSays: /2,55 € im Monat|3 Monate[^.]*2,55 €/,
    },
    {
      what: "50 % für 3 Monate, Englisch",
      browserLanguage: "en-US",
      discount: HALF_OFF_FOR_THREE_MONTHS_EN,
      card: ["First month €2.55", "From the 4th month €5.11", "Setup fee, one-time €2.22", "Today €4.77"],
      says: [/€2\.55 (?:in|for) the first month/, /discount[^.]*\b3 months/i, /from the 4th month[^.]*€5\.11 a month/i, /setup fee €2\.22/, /Today €4\.77/, /renews every month/i, /cancel monthly/i],
      neverSays: /€2\.55 a month|3 months[^.]*€2\.55/,
    },
    {
      what: "Nur der erste Monat ist gratis",
      browserLanguage: "de-DE",
      discount: FIRST_MONTH_FREE,
      card: ["Erster Monat 0,00 €", "Ab dem 2. Monat 5,11 €", "Setup-Gebühr, einmalig 2,22 €", "Heute 2,22 €"],
      says: [/Rabatt[^.]*\bnur\b[^.]*ersten Monat/, /ab dem 2\. Monat 5,11 € im Monat/i, /Heute 2,22 €/],
      neverSays: /0,00 € im Monat|\b1 Monate?\b/,
    },
    {
      what: "Dauerhaft 5 €, die sich heute auf Monat und Setup verteilen",
      browserLanguage: "de-DE",
      discount: FIVE_EUROS_OFF_FOREVER,
      card: ["Erster Monat 1,63 €", "Ab dem 2. Monat 0,11 €", "Setup-Gebühr, einmalig 0,70 €", "Heute 2,33 €"],
      says: [/1,63 € im ersten Monat/, /ab dem 2\. Monat 0,11 € im Monat/i, /Heute 2,33 €/],
      neverSays: /1,63 € im Monat|Rabatt[^.]*(?:\bnur\b|endet|\d Monat)|\bnur\b[^.]*ersten Monat/,
    },
  ]) {
    test(`${what}: Die Karte zeigt beide Preise, und der Satz vor dem Kaufknopf sagt, ab wann welcher gilt`, async () => {
      await visit({ search: "?tarif=starter", browserLanguage, session: discountedSession(discount) }, async ({ tab }) => {
        const shown = orderIn(await shownOrder(tab));
        assert.deepEqual(shown.card, card);
        for (const claim of says) assert.match(shown.sentence, claim);
        assert.doesNotMatch(shown.sentence, neverSays);
        assert.doesNotMatch(shown.sentence, /undefined|null|NaN|\{\w+\}/, "Im Satz steht ein Platzhalter");
      });
    });
  }

  test("Fällt der Rabatt bei offener Seite weg, steht wieder nur der normale Monatspreis da", async () => {
    await visit({ search: "?tarif=starter", session: discountedSession(HALF_OFF_FOR_THREE_MONTHS) }, async ({ tab }) => {
      assert.equal(orderIn(await shownOrder(tab)).card[0], "Erster Monat 2,55 €");
      await changeAtStripe(tab, sessionOf(STARTER));
      const { card, sentence } = orderIn(await tab.evaluate(SHOWN));
      assert.deepEqual(card, ["Jeden Monat 5,11 €", "Setup-Gebühr, einmalig 2,22 €", "Heute 7,33 €"]);
      assert.match(sentence, /5,11 € im Monat/);
      assert.doesNotMatch(sentence, /Rabatt/);
    });
  });
});

describe("/app/bezahlen: Gekauft wird nur zu dem Preis, der beim Klick da stand, auch für spätere Monate", { skip: SKIP }, () => {
  const ANSWERED = `window.__stripeAttrappe.confirmations.length > 0 || (window.__stripeAttrappe.serverUpdates.length > 0 && ${SHOWN}.messages.length > 0)`;

  for (const { what, before, after, laterRow } of [
    { what: "Der Preis nach dem Rabatt steigt von 5,11 € auf 6,11 €", before: HALF_OFF_FOR_THREE_MONTHS, after: HALF_OFF_THEN_DEARER, laterRow: "Ab dem 4. Monat 6,11 €" },
    { what: "Statt 3 Monaten ist nur noch 1 Monat gratis", before: THREE_MONTHS_FREE, after: FIRST_MONTH_FREE, laterRow: "Ab dem 2. Monat 5,11 €" },
  ]) {
    test(`${what}, während der Kauf läuft: Es wird nicht bezahlt, eine Meldung sagt es, und erst ein zweiter Klick kauft`, async () => {
      await visit({ search: "?tarif=starter", session: discountedSession(before) }, async ({ tab, answerWith }) => {
        await shownOrder(tab);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        answerWith({ session: discountedSession(after) });
        await buy(tab);
        await tab.until("Stripe bekommt die Bestätigung, oder eine Meldung steht da", ANSWERED);
        assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Gekauft wird zu Bedingungen, die der Käufer beim Klick nicht gesehen hat");
        const seen = await tab.evaluate(SHOWN);
        assert.match(seen.messages.join(" "), /Der Betrag hat sich geändert/);
        assert.equal(orderIn(seen).card[1], laterRow);

        await buy(tab);
        assert.equal((await confirmedPurchases(tab)).length, 1);
      });
    });
  }

  test("Wird nur die Steuer im gleichen Preis bekannt, während der Kauf läuft, geht er mit dem ersten Klick durch", async () => {
    await visit({ search: "?tarif=starter" }, async ({ tab, answerWith }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      answerWith({ session: sessionOf(STARTER, { taxStatus: TAX_READY, taxInclusive: amount("1,17 €") }) });
      await buy(tab);
      await tab.until("Stripe bekommt die Bestätigung, oder eine Meldung steht da", ANSWERED);
      const { confirmations } = await seenByStripe(tab);
      assert.deepEqual(confirmations.map(({ total }) => total), [STARTER.today.amount]);
    });
  });
});
