import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInitiationResponse } from "../../src/elevenlabs/registry.ts";

const TOKIO_SCHON_FREITAG = "2026-03-12T20:00:00.000Z";

const startinhalt = () =>
  buildInitiationResponse({
    kunde: { ownerName: "Jonas Beispiel", firstName: "Jonas", timezone: "Asia/Tokyo" },
    config: { voice: { elevenLabsToolToken: "", elevenLabsOutbound: { environment: "production" } } },
    call: { id: "anruf-1", tenantId: "mandant-1", status: "active", language: "de", callerIsOwner: false },
    jetzt: () => new Date(TOKIO_SCHON_FREITAG),
  }).dynamic_variables;

test("Ein Anruf geht ein: Der Agent kennt Name, Datum und Zeitzone des Kunden", () => {
  const { owner_name, owner_timezone, today } = startinhalt();

  assert.deepEqual(
    { owner_name, owner_timezone, today },
    { owner_name: "Jonas Beispiel", owner_timezone: "Asia/Tokyo", today: "Friday, 13 March 2026" },
  );
});

test("Ein Anruf geht ein: Ohne Auftrag bleiben Verbote, Hintergrund, Beziehung und schon Gesagtes leer, und der Agent sagt keinen Termin fest zu", () => {
  const { constraints, background, callee_relation, eroeffnung_gesagt, mandate } = startinhalt();

  assert.deepEqual(
    { constraints, background, callee_relation, eroeffnung_gesagt, mandate },
    {
      constraints: "",
      background: "",
      callee_relation: "",
      eroeffnung_gesagt: "",
      mandate:
        "You do NOT book appointments firmly. You take an appointment request down as a message with all details: day, time, and how long it's valid.",
    },
  );
});

test("Ein Anruf geht ein: Der Agent rät keine Zeitzone des Anrufers", () => {
  assert.equal(
    startinhalt().callee_timezone,
    '\nYou do not know which time zone the person you are calling is in, and you must not guess one. Never name an absolute time while the zone is unknown - no specific time, no clock time. Stay vague instead ("tomorrow morning") and let them name the exact time; then repeat it back together with the time zone they used.',
  );
});
