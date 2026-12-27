import assert from "node:assert/strict";
import { test } from "node:test";

import { gekuerzteNummer } from "../../src/kundenkonto/nummer-kuerzen.ts";

for (const [lage, nummer, gekuerzt] of [
  ["Deutschland, zweistellige Vorwahl", "+4915112345623", "+49 151 ••• 23"],
  ["Österreich, zweistellige Vorwahl", "+436601234567", "+43 660 ••• 67"],
  ["USA, einstellige Vorwahl", "+14155550123", "+1 415 ••• 23"],
  ["Kasachstan, einstellige Vorwahl", "+77011234589", "+7 701 ••• 89"],
  ["Irland, dreistellige Vorwahl", "+353871234567", "+353 871 ••• 67"],
  ["gerade noch drei verdeckte Ziffern", "+4915112323", "+49 151 ••• 23"],
  ["zu kurz, um drei Ziffern zu verdecken", "+491511223", "••• 23"],
  ["viel zu kurz", "+4915123", "••• 23"],
  ["keine Nummer gespeichert", null, null],
]) {
  test(`Der Kunde sieht seine eigene Nummer verdeckt: ${lage}, ${nummer} wird zu ${gekuerzt}`, () => {
    assert.equal(gekuerzteNummer(nummer), gekuerzt);
  });
}
