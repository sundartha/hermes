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
const BUCHUNG_VERLOREN = "[nutzung] buchung verloren";
const KI_EREIGNIS_VERLOREN = "[billing] ki-token-ereignis verloren:";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const LLM_ANTWORT = Object.freeze({
  id: "msg_ki_token",
  type: "message",
  role: "assistant",
  model: "claude-haiku-4-5",
  content: [{ type: "text", text: JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: "yes", actionItems: [] }) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: EINGABE_TOKEN, output_tokens: AUSGABE_TOKEN, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});

async function dienst(antworten) {
  const server = http.createServer((anfrage, antwort) => {
    let koerper = "";
    anfrage.on("data", (teil) => {
      koerper += teil;
    });
    anfrage.on("end", () => {
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end(JSON.stringify(antworten(anfrage, koerper)));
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

const llmAdresse = await dienst(() => LLM_ANTWORT);
const stripeAdresse = await dienst(() => ({}));
const gespraeche = await starteFertigeGespraeche();
after(() => gespraeche.close());

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: stripeAdresse,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_token_verloren",
  STRIPE_BUSINESS_PRICE_ID: "price_business_token_verloren",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
  ...gespraeche.env,
});

const { BASE_ENV } = await import("../helpers.js");
BASE_ENV.ANTHROPIC_BASE_URL = llmAdresse;
BASE_ENV.ELEVENLABS_API_BASE = gespraeche.env.ELEVENLABS_API_BASE;
const { starteHermesImTestprozess } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store/eingang.js");

const STOERUNG_SQL = `CREATE TABLE token_ausfall (an boolean);
  CREATE FUNCTION token_pruefen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.input_tokens > 0 AND EXISTS (SELECT 1 FROM token_ausfall) THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER token_pruefen BEFORE INSERT ON usage FOR EACH ROW EXECUTE FUNCTION token_pruefen();`;
const AUSFALL_AN_SQL = "INSERT INTO token_ausfall VALUES (true)";
const AUSFALL_AUS_SQL = "DELETE FROM token_ausfall";
const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const EREIGNISSE_SQL = `SELECT call_id, quantity::int AS menge, cost_cents::int AS cent
  FROM usage_event WHERE tenant_id = $1 AND kind = 'ai_token' ORDER BY call_id`;
const NUTZUNG_SQL = "SELECT input_tokens::int AS eingabe FROM usage WHERE tenant_id = $1";
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE tenant_id = $1 AND call_id = $2";

let eingerichtet;

async function einrichten() {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.exec(STOERUNG_SQL);
  return { hermes, tenantId };
}

async function aufbau(t) {
  eingerichtet ??= einrichten();
  const { hermes, tenantId } = await eingerichtet;
  const { db } = hermes;
  await db.query(AUSFALL_AUS_SQL);

  const lies = (sql, ...werte) =>
    db.transaction(async (transaktion) => {
      await transaktion.query(MANDANT_SQL, [tenantId]);
      return (await transaktion.query(sql, [tenantId, ...werte])).rows;
    });
  const nichtBehandelt = [];
  const merken = (grund) => nichtBehandelt.push(grund);
  process.on("unhandledRejection", merken);
  t.after(() => process.removeListener("unhandledRejection", merken));
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const zeilen = () => fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments.map(String).join(" "));

  async function anrufAbschliessen({ ausfall }) {
    const call = await nimmAnrufMitGespraechAn({
      store,
      gespraeche,
      angaben: { direction: "outbound", from: "+4915112345678", to: "+4915199998827", goal: "Termin", tenantId },
      transcript: [{ role: "caller", text: "Dienstag passt." }],
    });
    if (ausfall) await db.query(AUSFALL_AN_SQL);
    const antwort = await hermes.anfrage(`/voice/status?callId=${call.id}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });
    assert.equal(antwort.status, HTTP_OK);
    await antwort.arrayBuffer();
    await hermes.warteBis(t, async () => (await lies(MELDUNGEN_SQL, call.id))[0].anzahl > 0);
    await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
    await db.query(AUSFALL_AUS_SQL);
    return call.id;
  }

  const ereignisse = async (callId) => (await lies(EREIGNISSE_SQL)).filter((zeile) => zeile.call_id === callId);
  const eingabeTokens = async () => {
    return (await lies(NUTZUNG_SQL))[0]?.eingabe ?? 0;
  };
  return { tenantId, anrufAbschliessen, ereignisse, eingabeTokens, zeilen, nichtBehandelt };
}

test("Scheitert die Token-Buchung der Zusammenfassung, steht die Zusammenfassung am Anruf, das ai_token-Ereignis genau einmal da, und eine Zeile nennt den Verlust mit Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await aufbau(t);
  const vorher = await lauf.eingabeTokens();

  const callId = await lauf.anrufAbschliessen({ ausfall: true });

  assert.match((await store.leseCall(callId)).summary, new RegExp(ZUSAMMENFASSUNG), "die Zusammenfassung kommt trotzdem");
  assert.deepEqual((await lauf.ereignisse(callId)).map((zeile) => zeile.menge), [MENGE], "das ai_token-Ereignis ist unabhaengig gebucht, genau einmal");
  assert.equal(await lauf.eingabeTokens(), vorher, "die gescheiterte Token-Buchung steht nicht im Verbrauch");
  const verlust = lauf.zeilen().filter((zeile) => zeile.includes(BUCHUNG_VERLOREN) && zeile.includes("kante=trackUsage"));
  assert.equal(verlust.length, 1, `genau eine Verlustzeile, war: ${JSON.stringify(lauf.zeilen())}`);
  for (const teil of [`mandant=${lauf.tenantId}`, `anruf=${callId}`])
    assert.ok(verlust[0].includes(teil), `Verlustzeile nennt ${teil}: ${verlust[0]}`);
  assert.ok(!lauf.zeilen().some((zeile) => zeile.includes(ZUSAMMENFASSUNG) || zeile.includes("Dienstag passt")), "kein Gespraechsinhalt im Protokoll");
  assert.deepEqual(lauf.zeilen().filter((zeile) => zeile.startsWith(KI_EREIGNIS_VERLOREN)), [], "das Ereignis ist nicht verloren");
  assert.deepEqual(lauf.nichtBehandelt, [], "keine unbehandelte Ablehnung");
});

test("Gelingt die Token-Buchung der Zusammenfassung, steht sie genau einmal im Verbrauch und nichts meldet einen Verlust", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await aufbau(t);
  const vorher = await lauf.eingabeTokens();

  const callId = await lauf.anrufAbschliessen({ ausfall: false });

  assert.equal(await lauf.eingabeTokens(), vorher + EINGABE_TOKEN, "genau einmal gebucht, kein zweiter Versuch");
  assert.deepEqual((await lauf.ereignisse(callId)).map((zeile) => zeile.menge), [MENGE]);
  assert.deepEqual(lauf.zeilen().filter((zeile) => zeile.includes("verloren")), []);
  assert.deepEqual(lauf.nichtBehandelt, []);
});
