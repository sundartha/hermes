import assert from "node:assert/strict";
import { test } from "node:test";

import { gezahlterPreisAus, gutschriftCents } from "../../src/billing/wechselgutschrift.ts";

const TAG_S = 86_400;
const BEGINN = 1_798_761_600;
const MONAT = Object.freeze({ beginn: BEGINN, ende: BEGINN + 30 * TAG_S });
const nachTagen = (tage) => BEGINN + tage * TAG_S;

for (const { fall, gezahltCents, tage, restminuten, kontingent, erwartet } of [
  { fall: "Starter, Monatsmitte, 13 von 25 Minuten übrig: die halbe Restzeit ist der kleinere Anteil", gezahltCents: 999, tage: 15, restminuten: 13, kontingent: 25, erwartet: 500 },
  { fall: "Starter, Monatsmitte, alle Minuten verbraucht: kein Abzug", gezahltCents: 999, tage: 15, restminuten: 0, kontingent: 25, erwartet: 0 },
  { fall: "Plus, erster Tag, alle Minuten verbraucht: kein Abzug", gezahltCents: 1999, tage: 0, restminuten: 0, kontingent: 60, erwartet: 0 },
  { fall: "Starter, letzter Tag, nichts verbraucht: ein Dreißigstel des Preises", gezahltCents: 999, tage: 29, restminuten: 25, kontingent: 25, erwartet: 33 },
  { fall: "Plus, erster Tag, 15 von 60 Minuten übrig: die Minuten sind der kleinere Anteil", gezahltCents: 1999, tage: 0, restminuten: 15, kontingent: 60, erwartet: 500 },
  { fall: "Starter, eben erst gekauft, nichts verbraucht: der ganze Preis", gezahltCents: 999, tage: 0, restminuten: 25, kontingent: 25, erwartet: 999 },
  { fall: "alter Starter-Preis von 4,99 € mit 30 Minuten, Monatsmitte, 6 Minuten übrig: ein Fünftel des alten Preises", gezahltCents: 499, tage: 15, restminuten: 6, kontingent: 30, erwartet: 100 },
  { fall: "mit Gutschein nichts bezahlt: kein Abzug", gezahltCents: 0, tage: 0, restminuten: 25, kontingent: 25, erwartet: 0 },
  { fall: "Stripes Uhr geht eine Stunde vor, der Monat beginnt erst gleich: nie mehr als der gezahlte Preis", gezahltCents: 999, tage: -1 / 24, restminuten: 25, kontingent: 25, erwartet: 999 },
  { fall: "der Monat ist gerade abgelaufen: kein Abzug, nie ein Aufschlag", gezahltCents: 999, tage: 31, restminuten: 25, kontingent: 25, erwartet: 0 },
  { fall: "für den Tarif sind keine Minuten eingestellt: kein Abzug", gezahltCents: 999, tage: 15, restminuten: 0, kontingent: undefined, erwartet: 0 },
]) {
  test(`Abzug beim Wechsel nach oben, ${fall}`, () => {
    assert.equal(gutschriftCents({ gezahltCents, zeitraum: MONAT, zeitpunkt: nachTagen(tage), restminuten, kontingent }), erwartet);
  });
}

const abozeile = (amount, { proration = false, start = BEGINN, rabatte = [] } = {}) => ({
  amount,
  discount_amounts: rabatte.map((rabatt) => ({ amount: rabatt, discount: "di_1" })),
  period: { start, end: MONAT.ende },
  parent: { type: "subscription_item_details", subscription_item_details: { proration } },
});
const einmalzeile = (amount) => ({
  amount,
  discount_amounts: [],
  period: { start: BEGINN, end: BEGINN },
  parent: { type: "invoice_item_details", invoice_item_details: { proration: false }, subscription_item_details: null },
});
const rechnung = (...data) => ({ lines: { data } });

for (const { fall, rechnungen, erwartet } of [
  { fall: "die Rechnung des laufenden Monats zählt, nicht die des vorigen", rechnungen: [rechnung(abozeile(999)), rechnung(abozeile(499, { start: BEGINN - 30 * TAG_S }))], erwartet: 999 },
  { fall: "die Einrichtungsgebühr auf der ersten Rechnung zählt nicht", rechnungen: [rechnung(einmalzeile(200), abozeile(999))], erwartet: 999 },
  { fall: "eine Zeile, zu der Stripe keine Herkunft nennt, zählt nicht", rechnungen: [rechnung({ ...einmalzeile(200), parent: null }, abozeile(999))], erwartet: 999 },
  { fall: "ein Gutschein mindert, was gezahlt ist", rechnungen: [rechnung(abozeile(999, { rabatte: [500] }))], erwartet: 499 },
  { fall: "Stripe nennt gar keine Rabatte: der volle Preis ist gezahlt", rechnungen: [rechnung({ ...abozeile(999), discount_amounts: null })], erwartet: 999 },
  { fall: "ein Gutschein über den ganzen Preis: nichts gezahlt", rechnungen: [rechnung(abozeile(999, { rabatte: [999] }))], erwartet: 0 },
  { fall: "der Abzug eines früheren Wechsels am selben Tag zählt als bezahlt", rechnungen: [rechnung(abozeile(1999), einmalzeile(-999))], erwartet: 1999 },
  { fall: "ein Teilbetrag ist kein Monatspreis: unbekannt", rechnungen: [rechnung(abozeile(999, { proration: true }))], erwartet: null },
  { fall: "keine bezahlte Rechnung für den laufenden Monat: unbekannt", rechnungen: [], erwartet: null },
]) {
  test(`Gezahlter Preis des laufenden Monats, ${fall}`, () => {
    assert.equal(gezahlterPreisAus(rechnungen, BEGINN), erwartet);
  });
}
