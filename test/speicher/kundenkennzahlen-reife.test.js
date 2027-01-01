import assert from "node:assert/strict";
import { test } from "node:test";

import { istReif } from "../../src/betrieb/kundenkennzahlen.ts";

const ENDE_DER_WOCHE = "2027-01-11T00:00:00.000Z";

const FAELLE = [
  { lage: "Läuft die Woche noch", jetzt: "2027-01-10T23:59:59.000Z", offeneAnrufe: 0, reif: false },
  { lage: "Ist die Woche seit 59 Minuten vorbei, sodass Meldungen von Stripe noch fehlen können", jetzt: "2027-01-11T00:59:00.000Z", offeneAnrufe: 0, reif: false },
  { lage: "Ist die Woche seit 1 Stunde vorbei und kein Anruf mehr offen", jetzt: "2027-01-11T01:00:00.000Z", offeneAnrufe: 0, reif: true },
  { lage: "Ist die Woche seit 25 Stunden vorbei und noch ein Anruf offen", jetzt: "2027-01-12T01:00:00.000Z", offeneAnrufe: 1, reif: false },
  { lage: "Ist die Woche seit 47 Stunden vorbei, auch mit einem offenen Anruf", jetzt: "2027-01-12T23:00:00.000Z", offeneAnrufe: 1, reif: true },
];

for (const { lage, jetzt, offeneAnrufe, reif } of FAELLE) {
  test(`${lage}, ${reif ? "hält Hermes sie fest" : "wartet Hermes noch"}`, () => {
    assert.equal(istReif({ ende: new Date(ENDE_DER_WOCHE), jetzt: new Date(jetzt), offeneAnrufe }), reif);
  });
}
