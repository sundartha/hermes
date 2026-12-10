import assert from "node:assert/strict";
import { test } from "node:test";

import * as fehlergrund from "../../src/telephony/failure-reason.ts";
import { ergebnisZustand } from "../../src/telephony/ergebnis-zustand.ts";

const ANGENOMMEN_S = 23;
const SCHUTZREGEL_TEXT = "Conversation was stopped because the 'Religion and Politics' guardrail was triggered";

function anbieterAbbruchGrund(eingabe) {
  assert.equal(
    typeof fehlergrund.anbieterAbbruchGrund,
    "function",
    "failure-reason.ts bietet die reine Erkennung anbieterAbbruchGrund({ status, metadata }) an",
  );
  return fehlergrund.anbieterAbbruchGrund(eingabe);
}

const ERKENNUNG = [
  ["done, angenommen, Schutzregel-Satz", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } }, "content-guardrail"],
  ["done, angenommen, GUARDRAIL in Grossbuchstaben", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "GUARDRAIL" } }, "content-guardrail"],
  ["failed, angenommen, Schutzregel-Satz", { status: "failed", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } }, "content-guardrail"],
  ["failed, angenommen, anderer Fehler", { status: "failed", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "Something broke" } }, "provider-error"],
  ["done, angenommen, Client disconnected", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "Client disconnected: 1000" } }, null],
  ["done, angenommen, leerer Endgrund", { status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: "" } }, null],
  ["failed, nicht angenommen", { status: "failed", metadata: { call_duration_secs: 0 } }, null],
  ["failed, nicht angenommen, Schutzregel-Satz", { status: "failed", metadata: { call_duration_secs: 0, termination_reason: SCHUTZREGEL_TEXT } }, null],
  ["failed ohne metadata", { status: "failed" }, null],
  ["done mit leerem metadata", { status: "done", metadata: {} }, null],
];

for (const [name, eingabe, erwartet] of ERKENNUNG) {
  test(`7656 K8: Erkennung des Anbieter-Abbruchs - ${name} ergibt ${String(erwartet)}`, () => {
    assert.equal(anbieterAbbruchGrund(eingabe), erwartet, `erwartet ${String(erwartet)} fuer ${JSON.stringify(eingabe)}`);
  });
}

test("7656 K8: die Erkennung gibt nie den Anbieter-Text zurueck, nur ein festes Token", () => {
  const grund = anbieterAbbruchGrund({ status: "done", metadata: { call_duration_secs: ANGENOMMEN_S, termination_reason: SCHUTZREGEL_TEXT } });
  assert.ok(!String(grund).includes("Religion"), `kein Anbieter-Freitext im Grund: ${grund}`);
});

const BESTAETIGTER_ANRUF = {
  answeredAt: "2026-12-10T10:00:00.000Z",
  objectiveAchieved: true,
  result: { counterparty: { confirmed: true, declined: false } },
  transcript: [
    { role: "agent", text: "Guten Tag." },
    { role: "caller", text: "Ja, Dienstag passt." },
  ],
};

for (const grund of ["content-guardrail", "provider-error"]) {
  test(`7656 K1/K4: Fehlergrund ${grund} geht vor jedem Urteil -> nicht erledigt mit diesem Grund`, () => {
    assert.deepEqual(
      ergebnisZustand({ ...BESTAETIGTER_ANRUF, failureReason: grund }),
      { result_state: "not_done", result_reason: grund },
      `ein vom Anbieter abgebrochener Anruf ist nicht erledigt mit Grund ${grund}, auch wenn das Urteil bestaetigt`,
    );
  });

  test(`7656 K1/K4: Fehlergrund ${grund} geht auch ohne Annahme-Anker vor no-answer`, () => {
    assert.deepEqual(
      ergebnisZustand({ ...BESTAETIGTER_ANRUF, answeredAt: null, failureReason: grund }),
      { result_state: "not_done", result_reason: grund },
      `der Grund ${grund} wird nicht von einem fehlenden Anker verdraengt`,
    );
  });
}
