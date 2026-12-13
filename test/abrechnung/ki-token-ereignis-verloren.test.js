import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const EINGABE_TOKEN = 1_000_000;
const AUSGABE_TOKEN = 200_000;
const MENGE = EINGABE_TOKEN + AUSGABE_TOKEN;
const ZUSAMMENFASSUNG = "Termin am Dienstag bestätigt.";
const VERLOREN_LOG = "[billing] ki-token-ereignis verloren:";
const METER_EREIGNIS = "ai_tokens";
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

const meterMeldungen = [];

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
const stripeAdresse = await dienst((anfrage, koerper) => {
  if (anfrage.url === "/v1/billing/meter_events") meterMeldungen.push(Object.fromEntries(new URLSearchParams(koerper)));
  return {};
});

Object.assign(process.env, {
  PAYMENT_ENABLED: "true",
  STRIPE_API_BASE: stripeAdresse,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: "price_starter_ki_token",
  STRIPE_BUSINESS_PRICE_ID: "price_business_ki_token",
  BILLING_FLUSH_EPOCH: "2000-01-01T00:00:00.000Z",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  VOICE_TARIFF_DEFAULT_CENTS: "6",
});

const { BASE_ENV } = await import("../helpers.js");
BASE_ENV.ANTHROPIC_BASE_URL = llmAdresse;
const { starteHermesMitPglite } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store.js");

const STOERUNG_SQL = `CREATE TABLE ki_ausfall (an boolean);
  CREATE FUNCTION ki_pruefen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.kind = 'ai_token' AND EXISTS (SELECT 1 FROM ki_ausfall) THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER ki_pruefen BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION ki_pruefen();`;
const AUSFALL_AN_SQL = "INSERT INTO ki_ausfall VALUES (true)";
const AUSFALL_AUS_SQL = "DELETE FROM ki_ausfall";
const MANDANT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const EREIGNISSE_SQL = `SELECT call_id, quantity::int AS menge, cost_cents::int AS cent
  FROM usage_event WHERE tenant_id = $1 AND kind = 'ai_token' ORDER BY call_id`;
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE tenant_id = $1 AND call_id = $2";
const NUTZUNG_SQL = "SELECT input_tokens::int AS eingabe, output_tokens::int AS ausgabe FROM usage WHERE tenant_id = $1";

let eingerichtet;

async function einrichten() {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.exec(STOERUNG_SQL);
  return { hermes, tenantId, sessionCookie };
}

async function aufbau(t, { ausfall }) {
  eingerichtet ??= einrichten();
  const { hermes, tenantId, sessionCookie } = await eingerichtet;
  const { db } = hermes;
  await db.query(AUSFALL_AUS_SQL);

  const lies = (sql, ...werte) =>
    db.transaction(async (transaktion) => {
      await transaktion.query(MANDANT_SQL, [tenantId]);
      return (await transaktion.query(sql, [tenantId, ...werte])).rows;
    });

  async function zaehlerLauf() {
    meterMeldungen.length = 0;
    const antwort = await hermes.anfrage("/api/billing/flush-meters", { method: "POST", headers: { cookie: sessionCookie } });
    assert.equal(antwort.status, HTTP_OK);
    await antwort.arrayBuffer();
    await store.drainFlushes();
    return meterMeldungen.filter((meldung) => meldung.event_name === METER_EREIGNIS).map((meldung) => Number(meldung["payload[value]"]));
  }

  async function anrufAbschliessen() {
    const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Termin", tenantId, provider: "telnyx" });
    await store.persistCall(call.id);
    await store.markAnswered(call.id);
    await store.addTranscript(call.id, "caller", "Dienstag passt.");
    await store.drainFlushes();
    const antwort = await hermes.anfrage(`/voice/status?callId=${call.id}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });
    assert.equal(antwort.status, HTTP_OK);
    await antwort.arrayBuffer();
    await hermes.warteBis(t, async () => (await lies(MELDUNGEN_SQL, call.id))[0].anzahl > 0);
    await store.drainFlushes();
    return call.id;
  }

  const ereignisse = () => lies(EREIGNISSE_SQL);
  const nutzung = async () => {
    await store.save();
    return (await lies(NUTZUNG_SQL))[0] ?? { eingabe: 0, ausgabe: 0 };
  };
  const ausstehend = () => store.pendingMeterEvents().filter((ereignis) => ereignis.kind === "ai_token");
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const meldungen = () => fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments);
  const verloren = () => meldungen().filter(([kopf]) => kopf === VERLOREN_LOG);

  await zaehlerLauf();
  if (ausfall) await db.query(AUSFALL_AN_SQL);
  const heilen = () => db.query(AUSFALL_AUS_SQL);
  return { tenantId, anrufAbschliessen, ereignisse, nutzung, ausstehend, verloren, zaehlerLauf, heilen };
}

const zeileVon = (zeilen, callId) => zeilen.filter((zeile) => zeile.call_id === callId);

test("Bei gesunder Datenbank steht genau eine ai_token-Zeile in usage_event, und der Zählerlauf meldet sie", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await aufbau(t, { ausfall: false });

  const callId = await lauf.anrufAbschliessen();

  const zeilen = zeileVon(await lauf.ereignisse(), callId);
  assert.deepEqual(zeilen.map((zeile) => zeile.menge), [MENGE]);
  assert.deepEqual(lauf.ausstehend().map((ereignis) => [ereignis.callId, ereignis.quantity]), [[callId, MENGE]]);
  assert.deepEqual(await lauf.zaehlerLauf(), [MENGE]);
  assert.deepEqual(lauf.verloren(), []);
});

test("Scheitert das Schreiben, läuft der Abschluss weiter, die Nutzung ist gebucht und genau eine Logzeile nennt den Verlust", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gut = await aufbau(t, { ausfall: false });
  const gutAnruf = await gut.anrufAbschliessen();
  const [{ cent }] = zeileVon(await gut.ereignisse(), gutAnruf);
  assert.ok(cent > 0);
  t.mock.restoreAll();
  const lauf = await aufbau(t, { ausfall: true });
  const vorher = await lauf.nutzung();

  const callId = await lauf.anrufAbschliessen();

  assert.deepEqual(zeileVon(await lauf.ereignisse(), callId), []);
  assert.match((await store.leseCall(callId)).summary, new RegExp(ZUSAMMENFASSUNG));
  assert.deepEqual(await lauf.nutzung(), { eingabe: vorher.eingabe + EINGABE_TOKEN, ausgabe: vorher.ausgabe + AUSGABE_TOKEN });
  assert.deepEqual(lauf.verloren(), [
    [VERLOREN_LOG, `mandant=${lauf.tenantId} anruf=${callId} menge=${MENGE} cost_cents=${cent}`, "Datenbank weg"],
  ]);
});

test("Das verlorene Ereignis wird nach der Heilung nicht nachgeschrieben, die neue Buchung steht genau einmal da", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await aufbau(t, { ausfall: true });
  const verlorenerAnruf = await lauf.anrufAbschliessen();
  await lauf.heilen();

  const neuerAnruf = await lauf.anrufAbschliessen();
  await store.nutzungsereignisseNachladen(lauf.tenantId);
  await store.drainFlushes();

  const zeilen = await lauf.ereignisse();
  assert.deepEqual(zeileVon(zeilen, verlorenerAnruf), []);
  assert.deepEqual(zeileVon(zeilen, neuerAnruf).map((zeile) => zeile.menge), [MENGE]);
  assert.deepEqual(lauf.ausstehend().map((ereignis) => ereignis.callId), [neuerAnruf]);
});

test("Der Zählerlauf meldet das verlorene Ereignis weder an Stripe noch schreibt er es nachträglich", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await aufbau(t, { ausfall: true });
  const callId = await lauf.anrufAbschliessen();

  assert.deepEqual(lauf.ausstehend(), []);
  await lauf.heilen();
  assert.deepEqual(await lauf.zaehlerLauf(), []);
  assert.deepEqual(zeileVon(await lauf.ereignisse(), callId), []);
});
