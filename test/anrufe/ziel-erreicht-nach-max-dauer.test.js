import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedCall, seedState } from "../helpers.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 600000;
const MAX_DAUER_S = 120;
const MS_JE_SEKUNDE = 1000;
const ANRUF_ID = "call_3491_max";
const ANRUF_AKTIV = "active";
const GESPRAECH_PFAD = "/conversations/conv_max";
const ANRUF_STATUS_SQL = "SELECT status FROM call WHERE id = $1";
const TENANT = "t_3491_max";
const PROVIDER_SUMMARY = "The assistant asked about prices and ended the call.";
const MODEL_SUMMARY = "Preis fuer 5 l Olivenoel erfragt: 64,50 Euro.";

const conversationOf = (status) => ({
  conversation_id: "conv_max",
  status,
  transcript: [
    { role: "agent", message: "Preis fuer 5 l Olivenoel?" },
    { role: "user", message: "Preis genannt: 64,50 Euro" },
  ],
  analysis: { call_successful: "failure", transcript_summary: PROVIDER_SUMMARY },
  metadata: { call_duration_secs: MAX_DAUER_S, phone_call: { direction: "outbound", call_id: "otb_max" } },
});

const modelReply = (text) => ({
  id: "msg_3491_max",
  type: "message",
  role: "assistant",
  model: "claude-haiku-4-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 20, output_tokens: 30 },
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((bereit) => server.listen(0, "127.0.0.1", () => bereit(server)));
}

let model;
let elevenLabs;
let srv;

async function anrufNochAktiv() {
  if (!srv) return true;
  const { rows } = await srv.sql(ANRUF_STATUS_SQL, [ANRUF_ID]);
  return rows.some((zeile) => zeile.status === ANRUF_AKTIV);
}

before(async () => {
  model = await listen((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const antwort = { summary: MODEL_SUMMARY };
      res.end(JSON.stringify(modelReply(JSON.stringify(antwort))));
    });
  });
  elevenLabs = await listen(async (req, res) => {
    const aktiv = req.method === "GET" && req.url.endsWith(GESPRAECH_PFAD) ? await anrufNochAktiv() : true;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(conversationOf(aktiv ? "processing" : "done")));
  });
  srv = await starteHermesAufTestdatenbank({
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`,
      ANTHROPIC_API_KEY: "test-3491-key",
      ELEVENLABS_API_BASE: `http://127.0.0.1:${elevenLabs.address().port}`,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
      ...serverUhrUmgebung(MAX_DAUER_S * MS_JE_SEKUNDE),
    },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel", ...kontingentSaat() }],
      calls: [
        seedCall({
          id: ANRUF_ID,
          tenantId: TENANT,
          costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
          goal: "Preis fuer 5 l Olivenoel erfragen",
          elevenlabsConversationId: "conv_max",
          answeredAt: isoVor(0),
          fristAbfrageAt: isoVor(0),
          maxDurationS: MAX_DAUER_S,
        }),
      ],
    }),
  });
  await srv.hintergrund.anhalten();
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv.stop();
  await new Promise((r) => model.close(r));
  await new Promise((r) => elevenLabs.close(r));
});

test("Max-Dauer beendet den Anruf: das Gespraech wird trotzdem ausgewertet", { timeout: ZEITGRENZE_MS }, async () => {
  await stelleServerUhrVor(srv);
  await srv.hintergrund.starte("fristen");
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  await srv.hintergrund.starte("fristen");

  const { calls } = await srv.leseSpeicher();
  const { status, failureReason, summary } = calls.find((call) => call.id === ANRUF_ID);
  assert.deepEqual({ status, failureReason, summary }, { status: "completed", failureReason: "max-duration-cap", summary: MODEL_SUMMARY });
});
