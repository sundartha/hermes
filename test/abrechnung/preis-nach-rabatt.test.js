import assert from "node:assert/strict";
import { test } from "node:test";

import { preisNachRabatt } from "../../src/billing/abo-preis.ts";

const sekunden = (zeitpunkt) => Date.parse(zeitpunkt) / 1000;
const NAECHSTE_ABBUCHUNG = sekunden("2027-01-24T10:00:00Z");
const IN_DREI_MONATEN = sekunden("2027-03-24T10:00:00Z");
const IN_SECHS_MONATEN = sekunden("2027-06-24T10:00:00Z");

for (const { fall, listenpreisCents = 799, monatCents, rabattEnden, erwartet } of [
  { fall: "kein Rabatt: der Listenpreis", monatCents: 799, rabattEnden: [], erwartet: { preisCents: 799 } },
  { fall: "am Abo hängt ein Rabatt, der diese Monatszeile nicht senkt: der Listenpreis", monatCents: 799, rabattEnden: [null], erwartet: { preisCents: 799 } },
  { fall: "dauerhaft 100 %: 0 €", monatCents: 0, rabattEnden: [null], erwartet: { preisCents: 0 } },
  { fall: "dauerhaft 5 € weniger, davon 4,00 € auf dem Monat: 3,99 €", monatCents: 399, rabattEnden: [null], erwartet: { preisCents: 399 } },
  { fall: "100 % nur auf dieser Rechnung, am Abo hängt kein Rabatt mehr: 0 € für einen Monat, danach 7,99 €", monatCents: 0, rabattEnden: [], erwartet: { preisCents: 0, danachCents: 799 } },
  {
    fall: "50 % bis zum 24.03.2027: 3,99 € bis dahin, danach 7,99 €",
    monatCents: 399,
    rabattEnden: [IN_DREI_MONATEN],
    erwartet: { preisCents: 399, danachCents: 799, rabattBis: "2027-03-24T10:00:00.000Z" },
  },
  {
    fall: "zwei Rabatte bis zum 24.06. und 24.03.2027: 3,99 € nur bis zum früheren Ende, danach höchstens 7,99 €",
    monatCents: 399,
    rabattEnden: [IN_SECHS_MONATEN, IN_DREI_MONATEN],
    erwartet: { preisCents: 399, danachCents: 799, rabattBis: "2027-03-24T10:00:00.000Z" },
  },
  {
    fall: "der Rabatt endet genau mit der nächsten Abbuchung: 3,99 € für einen Monat, danach 7,99 €",
    monatCents: 399,
    rabattEnden: [NAECHSTE_ABBUCHUNG],
    erwartet: { preisCents: 399, danachCents: 799 },
  },
  { fall: "Monatszeile unbekannt, kein Rabatt am Abo: der Listenpreis", monatCents: null, rabattEnden: [], erwartet: { preisCents: 799 } },
  { fall: "Monatszeile unbekannt, aber ein Rabatt am Abo: lieber kein Preis als ein falscher", monatCents: null, rabattEnden: [null], erwartet: { preisCents: null } },
  { fall: "Listenpreis unbekannt: kein Preis", listenpreisCents: null, monatCents: 399, rabattEnden: [null], erwartet: { preisCents: null } },
]) {
  test(`Monatspreis nach Rabatt, ${fall}`, () => {
    assert.deepEqual(preisNachRabatt({ listenpreisCents, monatCents, rabattEnden, periodenende: NAECHSTE_ABBUCHUNG }), erwartet);
  });
}
