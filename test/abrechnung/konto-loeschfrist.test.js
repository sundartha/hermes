import { test } from "node:test";
import assert from "node:assert/strict";
import { fristAbgelaufen, KONTO_LOESCHFRIST_MONATE } from "../../src/billing/eingang.ts";

const JETZT_BELIEBIG = "2030-01-01T00:00:00.000Z";

const FAELLE = [
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-24T10:00:00.000Z", abgelaufen: true, warum: "genau 12 Kalendermonate" },
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-24T09:59:59.999Z", abgelaufen: false, warum: "eine Millisekunde vor 12 Kalendermonaten" },
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-23T10:00:00.000Z", abgelaufen: false, warum: "einen Tag vor 12 Kalendermonaten" },
  { gesperrtSeit: "2025-02-28T00:00:00.000Z", jetzt: "2026-02-28T00:00:00.000Z", abgelaufen: true, warum: "Monatsende ohne Schaltjahr" },
  { gesperrtSeit: "2024-02-29T00:00:00.000Z", jetzt: "2025-02-28T00:00:00.000Z", abgelaufen: true, warum: "29. Februar wird auf das Monatsende gekappt" },
  { gesperrtSeit: "2024-02-29T00:00:00.000Z", jetzt: "2025-02-27T23:59:59.999Z", abgelaufen: false, warum: "vor dem gekappten Monatsende" },
  { gesperrtSeit: "2025-12-24T23:30:00.000Z", jetzt: "2026-12-24T23:29:59.999Z", abgelaufen: false, warum: "in UTC gerechnet, nicht in Ortszeit" },
  { gesperrtSeit: "kaputt", jetzt: JETZT_BELIEBIG, abgelaufen: false, warum: "unlesbarer Text" },
  { gesperrtSeit: "2025-13-45T00:00:00Z", jetzt: JETZT_BELIEBIG, abgelaufen: false, warum: "kein gültiger Kalendertag" },
  { gesperrtSeit: "", jetzt: JETZT_BELIEBIG, abgelaufen: false, warum: "leer" },
  { gesperrtSeit: null, jetzt: JETZT_BELIEBIG, abgelaufen: false, warum: "nie gesperrt" },
];

test("Löschfrist: die Frist sind 12 Kalendermonate", () => {
  assert.equal(KONTO_LOESCHFRIST_MONATE, 12);
});

for (const fall of FAELLE) {
  test(`Löschfrist: gesperrt seit ${JSON.stringify(fall.gesperrtSeit)}, jetzt ${fall.jetzt} → ${fall.abgelaufen ? "abgelaufen" : "nicht abgelaufen"} (${fall.warum})`, () => {
    assert.equal(fristAbgelaufen(fall.gesperrtSeit, new Date(fall.jetzt)), fall.abgelaufen);
  });
}
