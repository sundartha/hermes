import assert from "node:assert/strict";
import { test } from "node:test";

import { quotaLeftPercent } from "../../apps/web/src/lib/subscribe.js";
import * as server from "../../src/billing/restminuten.ts";

const FAELLE = [
  { fall: "10 von 50 Minuten verbraucht", includedMinutes: 50, remainingMinutes: 40, prozent: 80 },
  { fall: "50 Minuten im Tarif und 10 dazugebucht, 15 verbraucht", includedMinutes: 60, remainingMinutes: 45, prozent: 75 },
  { fall: "zwei Drittel übrig, auf ganze Prozent gerundet", includedMinutes: 30, remainingMinutes: 20, prozent: 67 },
  { fall: "12,5 % verbraucht zählen als 13 %", includedMinutes: 8, remainingMinutes: 7, prozent: 87 },
  { fall: "eine letzte Minute übrig, nie 0 %", includedMinutes: 200, remainingMinutes: 1, prozent: 1 },
  { fall: "nichts verbraucht", includedMinutes: 50, remainingMinutes: 50, prozent: 100 },
  { fall: "alles verbraucht", includedMinutes: 50, remainingMinutes: 0, prozent: 0 },
  { fall: "keine Minuten enthalten", includedMinutes: 0, remainingMinutes: 0, prozent: 0 },
];

for (const { fall, includedMinutes, remainingMinutes, prozent } of FAELLE) {
  test(`Statuszeile und Kundenbereich nennen dieselbe übrige Gesprächszeit: ${prozent} % (${fall})`, () => {
    const quota = { includedMinutes, remainingMinutes };
    assert.deepEqual(
      { statuszeile: server.restanteil?.(quota), kundenbereich: quotaLeftPercent(quota) },
      { statuszeile: prozent, kundenbereich: prozent },
    );
  });
}
