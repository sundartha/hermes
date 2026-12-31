import { test } from "node:test";
import assert from "node:assert/strict";

import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { HTTP_OK, baueHarness, leererZustand, merkeSipKennung, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const LAUFZEIT_S = 30;
const PLATTE_VOLL = "53100";
const KOSTEN_USD = 0.12;
const GESPRAECH = {
  conversation_id: "conv_beleg_5747",
  status: "done",
  transcript: [{ role: "agent", message: "Understood, see you then. Goodbye." }],
  analysis: {
    call_successful: "success",
    transcript_summary: "Agreed on the paperwork to bring.",
    data_collection_results: { next_steps: { data_collection_id: "next_steps", value: "Bring the registration." } },
  },
  metadata: {
    call_duration_secs: LAUFZEIT_S,
    cost_fiat: KOSTEN_USD,
    termination_reason: "Client disconnected: 1000",
    error: null,
    phone_call: { call_id: "otb_5747abcdef", agent_number: "+4930123456" },
  },
};

async function laufeMitSchreibfehler(t, ausfall) {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  const { el, store, gebucht, ereignisse } = baueHarness(state);
  store.recordSipCallId = merkeSipKennung(state);
  store[ausfall] = () => {
    throw Object.assign(new Error("db weg 5747"), { code: PLATTE_VOLL });
  };
  await withFetch(
    async () => ({ ok: true, status: HTTP_OK, json: async () => GESPRAECH }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [ereignisse] }, () => gebucht.length > 0);
    },
  );
  return { call, gebucht };
}

test("Lassen sich die Ergebnisfelder eines Gespraechs nicht speichern, stehen SIP-Kennung und Absender trotzdem am Anruf, er endet als completed und wird mit einer Minute gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, gebucht } = await laufeMitSchreibfehler(t, "recordProviderCollectedFields");
  assert.equal(call.sipCallId, "otb_5747abcdef");
  assert.equal(call.fromActualE164, "+4930123456");
  assert.equal(call.status, "completed");
  assert.deepEqual(gebucht, [1]);
});

test("6759: Laesst sich die SIP-Kennung eines Gespraechs nicht speichern, endet der Anruf trotzdem als completed und wird mit einer Minute gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, gebucht } = await laufeMitSchreibfehler(t, "recordSipCallId");
  assert.equal(call.status, "completed");
  assert.deepEqual(gebucht, [1]);
});
