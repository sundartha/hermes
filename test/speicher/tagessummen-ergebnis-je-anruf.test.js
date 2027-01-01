import assert from "node:assert/strict";
import { test } from "node:test";

import { tagesergebnis } from "../../src/betrieb/tagessummen.ts";

const FAELLE = [
  { anruf: "Ein abgehobener und beendeter Anruf", abgehoben: true, beendet: true, status: "completed", grund: null, ergebnis: "angenommen" },
  { anruf: "Ein abgehobener Anruf, den die Minutengrenze beendet,", abgehoben: true, beendet: true, status: "completed", grund: "budget-exhausted", ergebnis: "angenommen" },
  { anruf: "Ein laufendes Gespräch", abgehoben: true, beendet: false, status: "active", grund: null, ergebnis: "laufend" },
  { anruf: "Ein Anruf, bei dem es noch klingelt,", abgehoben: false, beendet: false, status: "active", grund: null, ergebnis: "laufend" },
  { anruf: "Ein Anruf ohne Antwort", abgehoben: false, beendet: true, status: "failed", grund: "no-answer", ergebnis: "no-answer" },
  { anruf: "Ein Anruf ohne Antwort, dessen Ende noch nicht eingetragen ist,", abgehoben: false, beendet: false, status: "active", grund: "no-answer", ergebnis: "no-answer" },
  { anruf: "Ein besetzter Anruf", abgehoben: false, beendet: true, status: "failed", grund: "busy", ergebnis: "busy" },
  { anruf: "Ein abgebrochener Anruf", abgehoben: false, beendet: true, status: "failed", grund: "canceled", ergebnis: "canceled" },
  { anruf: "Ein gescheiterter Anruf mit Code", abgehoben: false, beendet: true, status: "failed", grund: "failed:603", ergebnis: "failed" },
  { anruf: "Ein nicht gewählter Anruf", abgehoben: false, beendet: true, status: "failed", grund: "not-placed:start-401", ergebnis: "not-placed" },
  { anruf: "Ein nicht erreichbarer Anruf", abgehoben: false, beendet: true, status: "failed", grund: "unreachable:invite-404", ergebnis: "unreachable" },
  { anruf: "Ein Anruf mit unklarem Ausgang", abgehoben: false, beendet: true, status: "failed", grund: "result-unknown:poll-timeout", ergebnis: "result-unknown" },
  { anruf: "Ein wegen Auslastung gescheiterter Anruf", abgehoben: false, beendet: true, status: "failed", grund: "at-capacity:queue-timeout", ergebnis: "at-capacity" },
  { anruf: "Ein Anruf mit unbekanntem Grund", abgehoben: false, beendet: true, status: "failed", grund: "xyz", ergebnis: "sonstige" },
  { anruf: "Ein nie abgehobener, beendeter Anruf ohne Grund", abgehoben: false, beendet: true, status: "completed", grund: null, ergebnis: "sonstige" },
  { anruf: "Ein gescheiterter Anruf ohne Grund", abgehoben: false, beendet: true, status: "failed", grund: null, ergebnis: "sonstige" },
  { anruf: "Ein Anruf, den der Kunde vor dem Abheben abbricht,", abgehoben: false, beendet: true, status: "cancelled", grund: null, ergebnis: "canceled" },
  { anruf: "Ein Gespräch, das der Kunde nach dem Abheben abbricht,", abgehoben: true, beendet: true, status: "cancelled", grund: null, ergebnis: "angenommen" },
  { anruf: "Ein vom Kunden abgebrochener Anruf, bei dem schon besetzt gemeldet war,", abgehoben: false, beendet: true, status: "cancelled", grund: "busy", ergebnis: "busy" },
];

for (const { anruf, abgehoben, beendet, status, grund, ergebnis } of FAELLE) {
  test(`${anruf} zählt in Grafana als ${ergebnis}`, () => {
    assert.equal(tagesergebnis({ abgehoben, beendet, status, grund }), ergebnis);
  });
}
