import assert from "node:assert/strict";
import { test } from "node:test";

import { leitungsendeAusgang } from "../../src/begriffe/failure-reason.ts";

const ABGESCHLOSSEN = { endstatus: "completed", fehlergrund: null };
const gescheitert = (fehlergrund) => ({ endstatus: "failed", fehlergrund });

const TABELLE = [
  { abgehoben: true, hangupCause: "normal_clearing", sipHangupCause: "200", ausgang: ABGESCHLOSSEN },
  { abgehoben: true, hangupCause: "user_busy", sipHangupCause: "486", ausgang: ABGESCHLOSSEN },
  { abgehoben: true, hangupCause: undefined, sipHangupCause: undefined, ausgang: ABGESCHLOSSEN },
  { abgehoben: false, hangupCause: "user_busy", sipHangupCause: "486", ausgang: gescheitert("busy") },
  { abgehoben: false, hangupCause: "user_busy", sipHangupCause: undefined, ausgang: gescheitert("busy") },
  { abgehoben: false, hangupCause: "no_answer", sipHangupCause: "480", ausgang: gescheitert("no-answer") },
  { abgehoben: false, hangupCause: "timeout", sipHangupCause: undefined, ausgang: gescheitert("no-answer") },
  { abgehoben: false, hangupCause: "originator_cancel", sipHangupCause: "487", ausgang: gescheitert("no-answer") },
  { abgehoben: false, hangupCause: "call_rejected", sipHangupCause: "603", ausgang: gescheitert("unreachable:invite-603") },
  { abgehoben: false, hangupCause: "not_found", sipHangupCause: "404", ausgang: gescheitert("unreachable:invite-404") },
  { abgehoben: false, hangupCause: "unspecified", sipHangupCause: "480", ausgang: gescheitert("unreachable:invite-480") },
  { abgehoben: false, hangupCause: "unspecified", sipHangupCause: "503", ausgang: gescheitert("not-placed:invite-503") },
  { abgehoben: false, hangupCause: "unspecified", sipHangupCause: undefined, ausgang: gescheitert("failed") },
  { abgehoben: false, hangupCause: undefined, sipHangupCause: undefined, ausgang: gescheitert("failed") },
  { abgehoben: false, hangupCause: "normal_clearing", sipHangupCause: "200", ausgang: null },
  { abgehoben: false, hangupCause: "normal_clearing", sipHangupCause: undefined, ausgang: null },
];

const beschreibe = (ausgang) => (ausgang ? `endet der Anruf als ${ausgang.endstatus} mit Grund ${ausgang.fehlergrund ?? "keiner"}` : "steht das Ende noch nicht fest, weil die Meldung vom Abheben fehlt");

for (const { abgehoben, hangupCause, sipHangupCause, ausgang } of TABELLE)
  test(`Meldet Telnyx das Auflegen ${abgehoben ? "nach" : "ohne"} Abheben mit ${hangupCause ?? "keiner Ursache"} und SIP ${sipHangupCause ?? "unbekannt"}, ${beschreibe(ausgang)}`, () => {
    assert.deepEqual(leitungsendeAusgang({ abgehoben, hangupCause, sipHangupCause }), ausgang);
  });
