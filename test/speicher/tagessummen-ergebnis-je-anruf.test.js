import assert from "node:assert/strict";
import { test } from "node:test";

import { tagesergebnis } from "../../src/store/tagessummen.ts";

const FAELLE = [
  { anruf: "Ein abgehobener und beendeter Anruf", abgehoben: true, beendet: true, grund: null, ergebnis: "angenommen" },
  { anruf: "Ein abgehobener Anruf, den die Minutengrenze beendet,", abgehoben: true, beendet: true, grund: "budget-exhausted", ergebnis: "angenommen" },
  { anruf: "Ein laufendes Gespräch", abgehoben: true, beendet: false, grund: null, ergebnis: "laufend" },
  { anruf: "Ein Anruf, bei dem es noch klingelt,", abgehoben: false, beendet: false, grund: null, ergebnis: "laufend" },
  { anruf: "Ein Anruf ohne Antwort", abgehoben: false, beendet: true, grund: "no-answer", ergebnis: "no-answer" },
  { anruf: "Ein Anruf ohne Antwort, dessen Ende noch nicht eingetragen ist,", abgehoben: false, beendet: false, grund: "no-answer", ergebnis: "no-answer" },
  { anruf: "Ein besetzter Anruf", abgehoben: false, beendet: true, grund: "busy", ergebnis: "busy" },
  { anruf: "Ein abgebrochener Anruf", abgehoben: false, beendet: true, grund: "canceled", ergebnis: "canceled" },
  { anruf: "Ein gescheiterter Anruf mit Code", abgehoben: false, beendet: true, grund: "failed:603", ergebnis: "failed" },
  { anruf: "Ein nicht gewählter Anruf", abgehoben: false, beendet: true, grund: "not-placed:start-401", ergebnis: "not-placed" },
  { anruf: "Ein nicht erreichbarer Anruf", abgehoben: false, beendet: true, grund: "unreachable:invite-404", ergebnis: "unreachable" },
  { anruf: "Ein Anruf mit unklarem Ausgang", abgehoben: false, beendet: true, grund: "result-unknown:poll-timeout", ergebnis: "result-unknown" },
  { anruf: "Ein wegen Auslastung gescheiterter Anruf", abgehoben: false, beendet: true, grund: "at-capacity:queue-timeout", ergebnis: "at-capacity" },
  { anruf: "Ein Anruf mit unbekanntem Grund", abgehoben: false, beendet: true, grund: "xyz", ergebnis: "sonstige" },
  { anruf: "Ein nie abgehobener, beendeter Anruf ohne Grund", abgehoben: false, beendet: true, grund: null, ergebnis: "sonstige" },
];

for (const { anruf, abgehoben, beendet, grund, ergebnis } of FAELLE) {
  test(`${anruf} zählt in Grafana als ${ergebnis}`, () => {
    assert.equal(tagesergebnis({ abgehoben, beendet, grund }), ergebnis);
  });
}
