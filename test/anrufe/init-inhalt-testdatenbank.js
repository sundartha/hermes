import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { calleeVon } from "./el-bein-attrappe.js";

const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const HTTP_OK = 200;
const KENNUNG = "fahrzeug";
let ereignisZaehler = 0;

export async function initInhaltAufTestdatenbank(srv, { callId, agentId = `agent_${KENNUNG}`, signal: testSignal }) {
  const anruf = async () => (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
  const ereignis = { data: { id: `evt-testdatenbank-${(ereignisZaehler += 1)}`, event_type: "call.answered", payload: { call_control_id: calleeVon(callId) } } };
  const angenommen = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ereignis),
  });
  assert.equal(angenommen.status, HTTP_OK);
  const bisAngenommen = (signal) =>
    srv.warteBis({ signal }, async () => {
      const stand = await anruf();
      if (stand?.answeredAt) return stand;
      assert.equal(stand?.status, "active", `Anruf ${callId} ist beendet, bevor er abgehoben wurde (${stand?.failureReason ?? "ohne Grund"})`);
      return null;
    });
  const { streamToken, from } = await warteAuf(() => `Annahme des Anrufs ${callId}`, bisAngenommen, testSignal);
  const koerper = { ...initBindungsKoerper({ bindung: streamToken, agentId, conversationId: `conv_${callId}` }), called_number: from };
  const antwort = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(koerper),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}
