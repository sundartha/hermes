import assert from "node:assert/strict";
import { test } from "node:test";
import { betraege } from "../src/scripts/bezahlen/preise.js";
import { STARTER, discountedSession, monthItem, setupItem } from "./bezahlseite.js";
import { amount, stripeSession } from "./stripe-attrappe.js";

const FOREVER = Object.freeze({ type: "forever" });
const ONCE = null;
const FOR_ONE_MONTH = Object.freeze({ type: "repeating", durationInMonths: 1 });
const FOR_THREE_MONTHS = Object.freeze({ type: "repeating", durationInMonths: 3 });
const euros = (text) => amount(text).amount;

const session = ({ first, off, next, recurring }) =>
  discountedSession({
    first: { month: amount(first[0]), setup: amount(first[1]), today: amount(first[2]) },
    off: { month: amount(off[0]), setup: amount(off[1]), today: amount(off[2]) },
    next: amount(next),
    recurring,
  });

for (const { what, given, later } of [
  { what: "dauerhaft 100 %", given: { first: ["0,00 €", "2,22 €", "2,22 €"], off: ["5,11 €", "0,00 €", "5,11 €"], recurring: FOREVER, next: "0,00 €" }, later: null },
  { what: "dauerhaft 5 €, heute auf Monat und Setup verteilt", given: { first: ["1,63 €", "0,70 €", "2,33 €"], off: ["3,48 €", "1,52 €", "5,00 €"], recurring: FOREVER, next: "0,11 €" }, later: { betrag: euros("0,11 €"), abMonat: 2, rabattMonate: null } },
  { what: "einmalig 100 %", given: { first: ["0,00 €", "2,22 €", "2,22 €"], off: ["5,11 €", "0,00 €", "5,11 €"], recurring: ONCE, next: "5,11 €" }, later: { betrag: euros("5,11 €"), abMonat: 2, rabattMonate: 1 } },
  { what: "1 Monat lang 100 %", given: { first: ["0,00 €", "2,22 €", "2,22 €"], off: ["5,11 €", "0,00 €", "5,11 €"], recurring: FOR_ONE_MONTH, next: "5,11 €" }, later: { betrag: euros("5,11 €"), abMonat: 2, rabattMonate: 1 } },
  { what: "3 Monate lang 50 %", given: { first: ["2,55 €", "2,22 €", "4,77 €"], off: ["2,56 €", "0,00 €", "2,56 €"], recurring: FOR_THREE_MONTHS, next: "2,55 €" }, later: { betrag: euros("5,11 €"), abMonat: 4, rabattMonate: 3 } },
  { what: "3 Monate lang 5 €, heute auf Monat und Setup verteilt", given: { first: ["1,63 €", "0,70 €", "2,33 €"], off: ["3,48 €", "1,52 €", "5,00 €"], recurring: FOR_THREE_MONTHS, next: "0,11 €" }, later: { betrag: euros("5,11 €"), abMonat: 4, rabattMonate: 3 } },
  { what: "nur auf die Setup-Gebühr", given: { first: ["5,11 €", "0,00 €", "5,11 €"], off: ["0,00 €", "2,22 €", "2,22 €"], recurring: ONCE, next: "5,11 €" }, later: null },
]) {
  test(`Rabatt ${what}: Der erste Monat kostet ${given.first[0]}, danach ${later ? `${later.betrag} ab Monat ${later.abMonat}` : "bleibt es dabei"}`, () => {
    const [month, setup, today] = given.first;
    assert.deepEqual(betraege(session(given)), { betragMonat: euros(month), betragSetup: euros(setup), betragHeute: euros(today), danach: later });
  });
}

for (const { what, discountAmounts } of [
  { what: "null", discountAmounts: null },
  { what: "eine leere Liste", discountAmounts: [] },
]) {
  test(`Stripe nennt als Rabatte ${what}: Der Monatspreis gilt dauerhaft`, () => {
    const withoutDiscount = stripeSession([{ ...monthItem(STARTER.month), discountAmounts }, setupItem(STARTER.setup)], { total: STARTER.today });
    assert.deepEqual(betraege(withoutDiscount), { betragMonat: euros("5,11 €"), betragSetup: euros("2,22 €"), betragHeute: euros("7,33 €"), danach: null });
  });
}
