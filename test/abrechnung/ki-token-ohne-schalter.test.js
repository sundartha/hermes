import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { nimmAnrufMitGespraechAn, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";

const EINGABE_TOKEN = 1_000_000;
const AUSGABE_TOKEN = 200_000;
const MENGE = EINGABE_TOKEN + AUSGABE_TOKEN;
const ZUSAMMENFASSUNG = "Termin am Dienstag bestätigt.";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const LLM_ANTWORT = Object.freeze({
  id: "msg_ki_token_ohne_schalter",
  type: "message",
  role: "assistant",
  model: "claude-haiku-4-5",
  content: [{ type: "text", text: JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: "yes", actionItems: [] }) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: EINGABE_TOKEN, output_tokens: AUSGABE_TOKEN, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});

async function dienst(antwortKoerper) {
  const server = http.createServer((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end(JSON.stringify(antwortKoerper));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

const llmAdresse = await dienst(LLM_ANTWORT);
const stripeAdresse = await dienst({});
const gespraeche = await starteFertigeGespraeche();
after(() => gespraeche.close());

Object.assign(process.env, {
  PAYMENT_ENABLED: "false",
  STRIPE_API_BASE: stripeAdresse,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_ki_token_ohne_schalter",
  STRIPE_BUSINESS_PRICE_ID: "price_business_ki_token_ohne_schalter",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
  ...gespraeche.env,
});

const { BASE_ENV } = await import("../helpers.js");
BASE_ENV.ANTHROPIC_BASE_URL = llmAdresse;
BASE_ENV.ELEVENLABS_API_BASE = gespraeche.env.ELEVENLABS_API_BASE;
BASE_ENV.PAYMENT_ENABLED = "false";
const { starteHermesImTestprozess } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store/eingang.js");

const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const EREIGNISSE_SQL = `SELECT call_id, quantity::int AS menge
  FROM usage_event WHERE tenant_id = $1 AND kind = 'ai_token' AND call_id = $2`;
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE tenant_id = $1 AND call_id = $2";

test(
  "Mit PAYMENT_ENABLED=false bucht der Abschluss eines Anrufs die KI-Token der Zusammenfassung als genau ein ai_token-Ereignis",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const hermes = laufendesHermes();
    await hermes.anmelden();
    const tenantId = await hermes.betreiberDarfAnrufen();
    const lies = (sql, ...werte) =>
      hermes.db.transaction(async (transaktion) => {
        await transaktion.query(MANDANT_SQL, [tenantId]);
        return (await transaktion.query(sql, [tenantId, ...werte])).rows;
      });

    const call = await nimmAnrufMitGespraechAn({
      store,
      gespraeche,
      angaben: { direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Termin", tenantId },
      transcript: [{ role: "caller", text: "Dienstag passt." }],
    });
    const antwort = await hermes.anfrage(`/voice/status?callId=${call.id}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });
    assert.equal(antwort.status, HTTP_OK);
    await antwort.arrayBuffer();
    await hermes.warteBis(t, async () => (await lies(MELDUNGEN_SQL, call.id))[0].anzahl > 0);
    await store.schreibvorgaengeAbwarten();

    assert.deepEqual(
      (await lies(EREIGNISSE_SQL, call.id)).map((zeile) => zeile.menge),
      [MENGE],
      "KI-Token werden immer als Ereignis gebucht, auch wenn PAYMENT_ENABLED=false in der Umgebung steht",
    );
  },
);
