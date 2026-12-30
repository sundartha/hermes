import { test } from "node:test";
import assert from "node:assert/strict";

import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const LAUFZEIT_S = 60;
const PLATTE_VOLL = "53100";
const SIP_KENNUNG = "otb_5747abcdef";
const ABSENDER = "+4930123456";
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
    phone_call: { call_id: SIP_KENNUNG, agent_number: ABSENDER },
  },
};

async function laufeMitSchreibfehler(t, ausfall) {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  const { el, store, gebucht, ereignisse } = baueHarness(state);
  const sipKennungen = [];
  store.recordSipCallId = (id, sip) => sipKennungen.push([id, sip]);
  store[ausfall] = () => {
    throw Object.assign(new Error("db weg 5747"), { code: PLATTE_VOLL });
  };
  const zeilen = await fehlerausgabeVonAsync(() =>
    withFetch(
      async () => ({ ok: true, status: HTTP_OK, json: async () => GESPRAECH }),
      async () => {
        await el.abfrageDurchLauf(call.id);
        await warteBis(t, { quellen: [ereignisse] }, () => gebucht.length > 0);
      },
    ),
  );
  return { call, zeilen, sipKennungen };
}

test("recordProviderCollectedFields scheitert im Abfrage-Weg: SIP-Kennung und Absender sind trotzdem gespeichert, Fehler wird mit Datenbankcode gemeldet, Anruf beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, zeilen, sipKennungen } = await laufeMitSchreibfehler(t, "recordProviderCollectedFields");
  assert.deepEqual(sipKennungen, [[call.id, SIP_KENNUNG]]);
  assert.equal(call.fromActualE164, ABSENDER);
  assert.ok(zeilen.some((z) => z.includes("[el-nachlauf] Anbieter-Ergebnis nicht gesichert") && z.includes(PLATTE_VOLL)), zeilen.join("\n"));
  assert.equal(call.status, "completed");
});

test("6759: recordSipCallId scheitert im Abfrage-Weg: Fehler wird mit Datenbankcode gemeldet, Anruf beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, zeilen } = await laufeMitSchreibfehler(t, "recordSipCallId");
  assert.ok(zeilen.some((z) => z.includes("[el-nachlauf] Anbieter-Ergebnis nicht gesichert") && z.includes(PLATTE_VOLL)), zeilen.join("\n"));
  assert.equal(call.status, "completed");
});
