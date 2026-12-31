import { test } from "node:test";
import assert from "node:assert/strict";

import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const ALTER_S = 5;
const GESPRAECHE = [
  { dauerS: 0, transcript: [] },
  { dauerS: 3, transcript: [{ role: "agent", message: "Hallo" }] },
];

for (const { dauerS, transcript } of GESPRAECHE) {
  test(`Meldet ElevenLabs nach einem ausgehenden Anruf ${dauerS} s Dauer, gilt nach dem Ende weiter der gemeldete Zeitpunkt des Abhebens`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const state = leererZustand();
    const call = seedAusgehenderElCall(state, { answeredVorS: ALTER_S, mitGespraech: true });
    const abgehobenUm = call.answeredAt;
    const { el, gebucht, ereignisse } = baueHarness(state);
    const gespraech = { conversation_id: "conv_4755_k2", status: "done", transcript, analysis: {}, metadata: { call_duration_secs: dauerS, error: null } };

    await withFetch(
      async () => ({ ok: true, status: HTTP_OK, json: async () => gespraech }),
      async () => {
        await el.abfrageDurchLauf(call.id);
        await warteBis(t, { quellen: [ereignisse] }, () => gebucht.length > 0);
      },
    );

    assert.notEqual(call.status, "active");
    assert.equal(call.answeredAt, abgehobenUm);
  });
}
