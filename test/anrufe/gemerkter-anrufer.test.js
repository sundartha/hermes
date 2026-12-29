import assert from "node:assert/strict";
import { test } from "node:test";

import { gemerkterAnrufer } from "../../src/begriffe/eingang.ts";

const FAELLE = [
  { anrufer: "+4915112345678", gemerkt: "+4915112345678", lage: "deutsches Handy" },
  { anrufer: "+49 151 1234-5678", gemerkt: "+4915112345678", lage: "Schreibweise mit Leerzeichen und Strich" },
  { anrufer: "+436601234567", gemerkt: "+436601234567", lage: "Handy aus einem anderen Land" },
  { anrufer: "anonymous", gemerkt: "", lage: "unterdrückt" },
  { anrufer: "unbekannt", gemerkt: "", lage: "keine Nummer" },
  { anrufer: "", gemerkt: "", lage: "leer" },
  { anrufer: undefined, gemerkt: "", lage: "nicht mitgeschickt" },
  { anrufer: "015112345678", gemerkt: "", lage: "ohne Ländervorwahl" },
  { anrufer: "+18095550123", gemerkt: "+18095550123", lage: "gewöhnliche Nummer in der Dominikanischen Republik" },
  { anrufer: "+19005551234", gemerkt: "", lage: "Bezahlnummer" },
  { anrufer: "+49015112345678", gemerkt: "", lage: "überzählige Null, keine gültige Nummer" },
];

for (const { anrufer, gemerkt, lage } of FAELLE) {
  test(`Beim Verbinden des Handys merkt sich Hermes für „${anrufer}“ (${lage}) ${gemerkt || "keine Nummer"}`, () => {
    assert.equal(gemerkterAnrufer(anrufer), gemerkt);
  });
}
