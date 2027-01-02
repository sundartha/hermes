import assert from "node:assert/strict";
import { test } from "node:test";

import { endCallRecordMitGrund } from "../../src/anrufdaten/anruf-ende.ts";

test("Wird ein Anruf ein zweites Mal beendet, bleiben Zustand, Ende und Grund der ersten Meldung stehen", () => {
  const bestand = { calls: [{ id: "call_1", status: "active", endedAt: null, failureReason: null }] };

  const erstes = endCallRecordMitGrund(bestand, "call_1", { status: "failed", grund: "busy", endedAt: "2026-01-01T10:00:00.000Z" });
  assert.equal(erstes.changed, true);

  const zweites = endCallRecordMitGrund(bestand, "call_1", { status: "completed", grund: "no-answer", endedAt: "2026-01-01T10:05:00.000Z" });
  assert.equal(zweites.changed, false);
  assert.equal(zweites.call.status, "failed");
  assert.equal(zweites.call.endedAt, "2026-01-01T10:00:00.000Z");
  assert.equal(zweites.call.failureReason, "busy");
});
