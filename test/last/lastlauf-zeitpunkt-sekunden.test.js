import assert from "node:assert/strict";
import { test } from "node:test";

import * as webhooks from "../../scripts/last/webhooks.mjs";

const TABELLE = [
  ["volle Sekunde", 1_800_000_000_000, 1_800_000_000],
  ["knapp vor der naechsten Sekunde wird abgerundet", 1_800_000_000_999, 1_800_000_000],
  ["naechste volle Sekunde", 1_800_000_001_000, 1_800_000_001],
  ["Null bleibt Null", 0, 0],
];

for (const [name, millisekunden, erwarteteSekunden] of TABELLE) {
  test(`Lastlauf-Zeitpunkt in Sekunden: ${name}`, () => {
    assert.equal(
      typeof webhooks.zeitpunktS,
      "function",
      "scripts/last/webhooks.mjs exportiert zeitpunktS, die eine Stelle fuer die Umrechnung Millisekunden in Sekunden",
    );
    assert.equal(
      webhooks.zeitpunktS(millisekunden),
      erwarteteSekunden,
      `zeitpunktS(${millisekunden}) ergibt die abgerundete Sekunde ${erwarteteSekunden}`,
    );
  });
}
