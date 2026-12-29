import { test } from "node:test";
import assert from "node:assert/strict";
import { besucherAdresse } from "../../src/utils/besucher-adresse.ts";

const FAELLE = [
  { fall: "eine IPv4-Adresse", kopf: "203.0.113.1", erwartet: "203.0.113.1" },
  { fall: "eine IPv6-Adresse", kopf: "2001:db8::1", erwartet: "2001:db8::1" },
  { fall: "keine Kopfzeile", kopf: undefined, erwartet: null },
  { fall: "ein leerer Wert", kopf: "", erwartet: null },
  { fall: "ein Wort", kopf: "quatsch", erwartet: null },
  { fall: "eine unmögliche IPv4-Adresse", kopf: "999.1.1.1", erwartet: null },
  { fall: "eine Adresse mit Port", kopf: "203.0.113.1:80", erwartet: null },
  { fall: "zwei Adressen aus doppelter Kopfzeile", kopf: "203.0.113.1, 203.0.113.2", erwartet: null },
];

for (const { fall, kopf, erwartet } of FAELLE) {
  test(`CF-Connecting-IP enthält ${fall}: Adresse des Besuchers ist ${erwartet ?? "unbekannt"}`, () => {
    assert.equal(besucherAdresse(kopf), erwartet);
  });
}
