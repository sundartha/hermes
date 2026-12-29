import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartFehlerGrund } from "../../src/begriffe/eingang.ts";

const FAELLE = [
  { failureReason: "busy", sipStatus: 486, grund: "busy" },
  { failureReason: "no-answer", sipStatus: 487, grund: "no-answer" },
  { failureReason: "no-answer", sipStatus: 480, grund: "no-answer" },
  { failureReason: "unknown", sipStatus: 603, grund: "unreachable:invite-603" },
  { failureReason: "unknown", sipStatus: 486, grund: "busy" },
  { failureReason: "unknown", sipStatus: 403, grund: "not-placed:invite-403" },
  { failureReason: "unknown", sipStatus: 403, fehlertext: "Outbound channel limit exceeded", grund: "at-capacity:invite-403" },
  { failureReason: "unknown", sipStatus: 503, grund: "not-placed:invite-503" },
  { failureReason: "rejected-by-carrier", sipStatus: 404, grund: "unreachable:invite-404" },
  { failureReason: "unknown", sipStatus: undefined, grund: "failed" },
  { failureReason: "unknown", sipStatus: "Forbidden", grund: "failed" },
  { failureReason: "unknown", sipStatus: 399, grund: "failed" },
  { failureReason: "unknown", sipStatus: 700, grund: "failed" },
  { failureReason: undefined, sipStatus: undefined, grund: "failed" },
];

for (const { grund, ...eingabe } of FAELLE) {
  const { failureReason, sipStatus, fehlertext } = eingabe;
  test(`ElevenLabs meldet den Anrufstart als gescheitert mit ${failureReason}, SIP ${sipStatus}${fehlertext ? `, „${fehlertext}“` : ""}: Der Anruf bekommt den Grund ${grund}`, () => {
    assert.equal(anrufstartFehlerGrund(eingabe), grund);
  });
}
