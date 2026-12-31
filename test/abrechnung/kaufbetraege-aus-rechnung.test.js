import assert from "node:assert/strict";
import { test } from "node:test";

import { kaufbetraegeAus } from "../../src/billing/abo-preis.ts";
import { kaufrechnung } from "../gemeinsam/stripe-kaufrechnung.js";

const OHNE_GUTSCHEIN = kaufrechnung({ faellig: 999 });
const [EINRICHTUNG, MONAT] = OHNE_GUTSCHEIN.lines.data;
const mitZeilen = (...data) => ({ ...OHNE_GUTSCHEIN, lines: { ...OHNE_GUTSCHEIN.lines, data } });

for (const { fall, rechnung, erwartet } of [
  { fall: "ohne Gutschein: 2,00 € Einrichtung, 9,99 € heute", rechnung: OHNE_GUTSCHEIN, erwartet: { einrichtungCents: 200, heuteCents: 999 } },
  {
    fall: "mit 100 % Rabatt: 0 € Einrichtung, 0 € heute",
    rechnung: kaufrechnung({ monat: { cent: 799, rabatt: 799 }, einrichtung: { cent: 200, rabatt: 200 }, faellig: 0 }),
    erwartet: { einrichtungCents: 0, heuteCents: 0 },
  },
  {
    fall: "mit 5 € festem Rabatt, von Stripe auf beide Zeilen verteilt: 1,00 € Einrichtung, 4,99 € heute",
    rechnung: kaufrechnung({ monat: { cent: 799, rabatt: 400 }, einrichtung: { cent: 200, rabatt: 100 }, faellig: 499 }),
    erwartet: { einrichtungCents: 100, heuteCents: 499 },
  },
  { fall: "nur mit der Monatszeile: 0 € Einrichtung", rechnung: kaufrechnung({ einrichtung: null, faellig: 799 }), erwartet: { einrichtungCents: 0, heuteCents: 799 } },
  { fall: "deren Zahlung noch unterwegs ist: der fällige Betrag zählt", rechnung: { ...OHNE_GUTSCHEIN, amount_paid: 0 }, erwartet: { einrichtungCents: 200, heuteCents: 999 } },
  { fall: "ohne Angabe von Rabatten: die vollen Beträge", rechnung: mitZeilen({ ...EINRICHTUNG, discount_amounts: null }, MONAT), erwartet: { einrichtungCents: 200, heuteCents: 999 } },
  { fall: "mit einer Zeile, zu der Stripe keine Herkunft nennt: sie zählt zur Einrichtung", rechnung: mitZeilen({ ...EINRICHTUNG, parent: null }, MONAT), erwartet: { einrichtungCents: 200, heuteCents: 999 } },
  { fall: "eines Tarifwechsels: kein Kauf, keine Beträge", rechnung: { ...OHNE_GUTSCHEIN, billing_reason: "subscription_update" }, erwartet: null },
  { fall: "eines Folgemonats: kein Kauf, keine Beträge", rechnung: { ...OHNE_GUTSCHEIN, billing_reason: "subscription_cycle" }, erwartet: null },
  { fall: "ohne Zeilen: keine Beträge", rechnung: mitZeilen(), erwartet: null },
  { fall: "die Stripe unvollständig liefert: keine Beträge und kein Abbruch", rechnung: { total: 0 }, erwartet: null },
  { fall: "von der nur die Kennung da ist: keine Beträge", rechnung: "in_kauf", erwartet: null },
  { fall: "die es nicht gibt: keine Beträge", rechnung: null, erwartet: null },
]) {
  test(`Beträge des Kaufs aus einer Rechnung ${fall}`, () => {
    assert.deepEqual(kaufbetraegeAus(rechnung), erwartet);
  });
}
