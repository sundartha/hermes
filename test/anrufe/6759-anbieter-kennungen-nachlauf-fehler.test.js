import assert from "node:assert/strict";
import { test } from "node:test";

import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { HTTP_OK, baueHarness, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";
import { waitUntil, withFetch } from "../helpers.js";

const SIP_KENNUNG = "otb_6759abcdef";
const ABSENDER = "+4930123456";

const GESPRAECH = {
  conversation_id: "conv_6759",
  status: "done",
  transcript: [{ role: "agent", message: "Understood, see you then. Goodbye." }],
  analysis: { call_successful: "success", transcript_summary: "Agreed.", data_collection_results: {} },
  metadata: { call_duration_secs: 60, cost_fiat: 0.12, termination_reason: "Client disconnected: 1000", error: null, phone_call: { call_id: SIP_KENNUNG, agent_number: ABSENDER } },
};

async function nachlaufMitAusfall(ausfall) {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: 60, mitGespraech: true });
  const freigegeben = [];
  const { el, store } = baueHarness(state);
  const belege = [];
  store.recordCallCostEvidence = (eingabe) => belege.push(eingabe);
  store[ausfall] = async () => {
    throw new Error("db weg 6759");
  };
  store.leitungsplaetze = { freigeben: (id) => freigegeben.push(id) };
  const zeilen = await fehlerausgabeVonAsync(() =>
    withFetch(
      async () => ({ ok: true, status: HTTP_OK, json: async () => GESPRAECH }),
      async () => {
        await el.abfrageDurchLauf(call.id);
        await waitUntil(() => freigegeben.length > 0);
      },
    ),
  );
  return { call, zeilen, belege };
}

for (const ausfall of ["recordSipCallId", "recordActualSender"]) {
  test(`6759 K6: ${ausfall} lehnt die Datenbank ab: Kostenbeleg gebucht, Fehler gemeldet, Anruf beendet`, async () => {
    const { call, zeilen, belege } = await nachlaufMitAusfall(ausfall);
    assert.ok(belege.some((beleg) => beleg.traeger === "elevenlabs_convai"), JSON.stringify(belege));
    assert.ok(zeilen.some((z) => z.includes("[el-nachlauf] Anbieter-Ergebnis nicht gesichert") && z.includes("db weg 6759")), zeilen.join("\n"));
    assert.equal(call.status, "completed");
  });
}
