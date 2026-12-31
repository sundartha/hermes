import assert from "node:assert/strict";
import { test } from "node:test";

import { preisAbNaechsterAbbuchung } from "../../src/billing/abo-preis.ts";

const sekunden = (zeitpunkt) => Date.parse(zeitpunkt) / 1000;
const NAECHSTE_ABBUCHUNG = sekunden("2027-01-24T10:00:00Z");
const IN_DREI_MONATEN = sekunden("2027-03-24T10:00:00Z");

for (const { fall, listenpreisCents = 799, monatCents, rabattEnden, erwartet } of [
  { fall: "kein Rabatt: der Listenpreis", monatCents: 799, rabattEnden: [], erwartet: { preisCents: 799 } },
  { fall: "dauerhaft 50 %: 3,99 €", monatCents: 399, rabattEnden: [null], erwartet: { preisCents: 399 } },
  { fall: "dauerhaft 100 %: 0 €", monatCents: 0, rabattEnden: [null], erwartet: { preisCents: 0 } },
  {
    fall: "50 % bis zum 24.03.2027: 3,99 € bis dahin, danach 7,99 €",
    monatCents: 399,
    rabattEnden: [IN_DREI_MONATEN],
    erwartet: { preisCents: 399, danachCents: 799, rabattBis: "2027-03-24T10:00:00.000Z" },
  },
  { fall: "der Rabatt galt nur im laufenden Monat: der Listenpreis", monatCents: 0, rabattEnden: [], erwartet: { preisCents: 799 } },
  { fall: "der Rabatt endet genau mit der nächsten Abbuchung: der Listenpreis", monatCents: 399, rabattEnden: [NAECHSTE_ABBUCHUNG], erwartet: { preisCents: 799 } },
  { fall: "ein laufender Rabatt fehlt noch auf der letzten Rechnung: lieber kein Preis als ein falscher", monatCents: 799, rabattEnden: [null], erwartet: { preisCents: null } },
  { fall: "Monatszeile unbekannt, kein Rabatt am Abo: der Listenpreis", monatCents: null, rabattEnden: [], erwartet: { preisCents: 799 } },
  { fall: "Monatszeile unbekannt, aber ein Rabatt am Abo: lieber kein Preis als ein falscher", monatCents: null, rabattEnden: [null], erwartet: { preisCents: null } },
  { fall: "Listenpreis unbekannt: kein Preis", listenpreisCents: null, monatCents: 399, rabattEnden: [null], erwartet: { preisCents: null } },
]) {
  test(`Monatspreis ab der nächsten Abbuchung, ${fall}`, () => {
    assert.deepEqual(preisAbNaechsterAbbuchung({ listenpreisCents, monatCents, rabattEnden, periodenende: NAECHSTE_ABBUCHUNG }), erwartet);
  });
}
