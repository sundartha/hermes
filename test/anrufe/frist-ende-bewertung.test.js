import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const MAX_DAUER_S = 2;
const ZEITGRENZE_MS = 120_000;
const ZEILEN = [{ role: "agent", text: "Preis fuer 5 l Olivenoel?" }];
const CALLER_ZEILEN = [
  { role: "caller", text: "Guten Tag, hier ist Frau Berger vom Labor." },
  { role: "agent", text: "Wie kann ich helfen?" },
  { role: "caller", text: "Bitte rufen Sie mich morgen zurueck, es geht um die Probe 4711." },
];
const NICHT_ERREICHBAR = "http://127.0.0.1:9";

const anruf = (id, zusatz) => seedCall({ id, answeredAt: new Date().toISOString(), maxDurationS: MAX_DAUER_S, ...zusatz });

test("Frist-Ende Bewertung: erreicht ein Anruf seine Hoechstdauer, endet er bei jeder Anrufart regulaer, ein- wie ausgehend, und nennt die Hoechstdauer als Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { FRISTEN_TAKT_MS: "40", ANTHROPIC_BASE_URL: NICHT_ERREICHBAR, ANTHROPIC_API_KEY: "test-frist-ende-key" },
    seed: seedState({
      calls: [
        anruf("call_el_mit", { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, transcript: ZEILEN }),
        anruf("call_el_ohne", { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, transcript: [] }),
        anruf("call_fremd", { transcript: ZEILEN }),
        anruf("call_eingehend", { direction: "inbound", transcript: CALLER_ZEILEN }),
      ],
    }),
  });
  try {
    const stand = await srv.warteBis(t, async () => {
      const s = await srv.leseSpeicher();
      return s.calls.every((c) => c.status !== "active") && s;
    });
    const enden = stand.calls.map(({ id, status, failureReason }) => ({ id, status, failureReason })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(enden, [
      { id: "call_eingehend", status: "completed", failureReason: "max-duration-cap" },
      { id: "call_el_mit", status: "completed", failureReason: "max-duration-cap" },
      { id: "call_el_ohne", status: "completed", failureReason: "max-duration-cap" },
      { id: "call_fremd", status: "completed", failureReason: "max-duration-cap" },
    ]);
  } finally {
    await srv.stop();
  }
});
