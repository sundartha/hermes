import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import {
  CONVERSATION_DONE_WITH_ANALYSIS,
  CONVERSATION_FAILED_INVALID_DESTINATION,
  CONVERSATION_VORFALL_2026_09_02,
} from "../fixtures/elevenlabs-conversations.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser, warteBis } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { withFetch } = await import("../helpers.js");
const { neueAbrechnungsverfolgung } = await import("../helpers/abrechnungsverfolgung.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { beendeAnruf, erzeugeTexte, makeSpeicherTexteErzeugt } = await import("../../src/anrufe/eingang.ts");
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");

const HTTP_OK = 200;
const GRENZE = { timeout: 120_000 };
const KONTO = { apiKey: "test-key", apiBase: "https://el.test" };
const AGENT_ID = "agent_stimmen";
const AGENT_URL = `${KONTO.apiBase}/v1/convai/agents/${AGENT_ID}`;
const ABSENDER_BEIM_ANBIETER = "+15005550001";
const ZEHN_SEKUNDEN_MS = 10_000;
const EINE_MILLISEKUNDE = 1;

const okAntwort = (koerper) => ({ ok: true, status: HTTP_OK, json: async () => koerper });

async function angenommenerAnruf(kunde, { vorspannGespielt = false } = {}) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [kunde]);
  const store = makePgStoreMitSperre({ withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) });
  await store.init();
  const angelegt = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", goal: "Test", tenantId: kunde, language: "de" });
  const { id } = angelegt;
  const gespraechId = `conv_${kunde}`;
  angelegt.elevenlabsConversationId = gespraechId;
  await store.persistCall(id);
  await store.markAnswered(id);
  if (vorspannGespielt) await store.recordBridgedAt(id, new Date().toISOString());
  const abrechnung = new EventEmitter();
  const anruf = { id, gespraechId, abgehobenUm: (await store.leseCall(id)).answeredAt, abgerechnet: false, abrechnung };
  anruf.lies = () => store.leseCall(id);
  anruf.el = elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(makeSpeicherTexteErzeugt()),
    store: { ...store, releaseOutboundReserve: async () => {}, recordUsageEventBestaetigt: async () => {} },
    config: withConfigNamespaces({ elevenLabsOutbound: { ...KONTO, agentId: AGENT_ID }, telnyxElevenLabs: { voiceId: "standard" } }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk: () => () => {
      anruf.abgerechnet = true;
      abrechnung.emit("aenderung");
    },
    finishCall: () => {},
  });
  return anruf;
}

const alsAntwortZu = (gespraech, { gespraechId }) => ({ ...gespraech, conversation_id: gespraechId });

async function beendetMit(t, kunde, { gespraech, agentAntwort = {}, vorspannGespielt = false }) {
  const anruf = await angenommenerAnruf(kunde, { vorspannGespielt });
  await withFetch(
    async (url) => okAntwort(url === AGENT_URL ? agentAntwort : alsAntwortZu(gespraech, anruf)),
    async () => {
      await anruf.el.abfrageDurchLauf(anruf.id);
      await warteBis(t, { quellen: [anruf.abrechnung] }, () => anruf.abgerechnet);
    },
  );
  return { abgehobenUm: anruf.abgehobenUm, call: await anruf.lies() };
}

test("Antwortet ElevenLabs zu einer Nummer, die es nicht gibt, ohne Auswertung und mit SIP 404, scheitert der Anruf mit diesem Grund, ohne Gespraech, ohne Zusammenfassung und mit dem gemessenen Absender", GRENZE, async (t) => {
  const gescheitert = CONVERSATION_FAILED_INVALID_DESTINATION;
  const telefonie = { ...gescheitert.metadata.phone_call, agent_number: ABSENDER_BEIM_ANBIETER };
  const { call, abgehobenUm } = await beendetMit(t, "t_ziel_ungueltig", { gespraech: { ...gescheitert, metadata: { ...gescheitert.metadata, phone_call: telefonie } } });

  assert.equal(call.status, "failed");
  assert.equal(call.failureReason, "unreachable:invite-404-D11");
  assert.deepEqual(call.transcript, []);
  assert.equal(call.summary, null);
  assert.equal(call.answeredAt, abgehobenUm);
  assert.deepEqual([call.fromActualE164, call.fromSource], [ABSENDER_BEIM_ANBIETER, "provider_measured"]);
});

test("Nach einem fertigen Gespraech stehen dessen Zeilen woertlich am Anruf, die Kurzfassung von ElevenLabs nicht, und das Abheben bleibt der gemeldete Zeitpunkt", GRENZE, async (t) => {
  const { call, abgehobenUm } = await beendetMit(t, "t_gespraech_fertig", { gespraech: CONVERSATION_DONE_WITH_ANALYSIS });

  assert.equal(call.status, "completed");
  assert.deepEqual(
    call.transcript.map(({ role, text }) => ({ role, text })),
    [
      { role: "agent", text: "Hello, this is an AI assistant calling on behalf of Jonas Beispiel. This conversation will be summarised for the person I represent." },
      { role: "caller", text: "Okay, cool. What do you want?" },
    ],
  );
  assert.equal(call.summary, null);
  assert.equal(call.answeredAt, abgehobenUm);
});

test("Die Aufzeichnung des Vorfalls vom 2026-09-02 im oeffentlichen Repo enthaelt keinen Klarnamen und keine Rufnummer", () => {
  assert.doesNotMatch(JSON.stringify(CONVERSATION_VORFALL_2026_09_02), /Antonio|Fotiadis|[+"]\d{7,}/);
});

const STIMME_VON_HERMES = "cqPdIo76zSHFDcSZpFov";
const STIMME_DES_AGENTEN = "stimme_beim_anbieter";
const agent = (eigene, ueberschreibbar) => ({
  conversation_config: { tts: { voice_id: eigene } },
  platform_settings: { overrides: { conversation_config_override: { tts: { voice_id: ueberschreibbar } } } },
});

for (const { kunde, fall, agentAntwort, vorspannGespielt = true, erwartet } of [
  { kunde: "t_stimme_gleich", fall: "der Agent hat dieselbe Stimme", agentAntwort: agent(STIMME_VON_HERMES, false), erwartet: 1 },
  { kunde: "t_stimme_allein", fall: "ohne Vorspann ist nur die eigene Stimme des Agenten zu hoeren", agentAntwort: agent(STIMME_DES_AGENTEN, false), vorspannGespielt: false, erwartet: 1 },
  { kunde: "t_stimme_text", fall: "die Freigabe steht nur als Text da und gilt nicht", agentAntwort: agent(STIMME_DES_AGENTEN, "true"), erwartet: 2 },
  { kunde: "t_stimme_ohne_freigabe", fall: "der Agent nennt keine Freigabe", agentAntwort: { conversation_config: { tts: { voice_id: STIMME_DES_AGENTEN } } }, erwartet: 2 },
  { kunde: "t_stimme_fehlt", fall: "der Agent nennt nichts zur Sprache", agentAntwort: {}, erwartet: undefined },
])
  test(`Zahl der Stimmen im Anruf ist ${erwartet ?? "unbekannt"}: ${fall}`, GRENZE, async (t) => {
    const { call } = await beendetMit(t, kunde, { gespraech: CONVERSATION_DONE_WITH_ANALYSIS, agentAntwort, vorspannGespielt });
    assert.equal(call.elDetectorCounts.stimmenAnzahl, erwartet);
  });

test("Stimmen am Anrufdatensatz: das Auflegen beim Abbruch wartet nicht auf die Agentenabfrage", GRENZE, async (t) => {
  const anruf = await angenommenerAnruf("t_abbruch");
  const anfragen = [];
  const anbieter = new EventEmitter();
  await withFetch(
    (url, { method }) => {
      anfragen.push({ url, method });
      anbieter.emit("aenderung");
      return url === AGENT_URL ? new Promise(() => {}) : Promise.resolve(okAntwort(alsAntwortZu(CONVERSATION_DONE_WITH_ANALYSIS, anruf)));
    },
    async () => {
      void anruf.el.endActiveCall(anruf.id);
      await warteBis(t, { quellen: [anbieter] }, () => anfragen.some(({ method }) => method === "DELETE"));
    },
  );
  assert.deepEqual(anfragen.filter(({ url }) => url === AGENT_URL), []);
  assert.equal((await anruf.lies()).elDetectorCounts?.stimmenAnzahl, undefined);
});

test("Schweigt ElevenLabs auf die Frage nach der Stimme, endet der Anruf nach zehn Sekunden mit dem ganzen Gespraech, und die Zahl der Stimmen fehlt", GRENZE, async (t) => {
  const anruf = await angenommenerAnruf("t_anbieter_schweigt");
  const gefragt = Promise.withResolvers();
  const schweigen = ({ headers, signal }) => {
    gefragt.resolve(headers["xi-api-key"]);
    return new Promise((_, ablehnen) => signal.addEventListener("abort", () => ablehnen(signal.reason)));
  };
  steuereTestUhr({ art: "anhalten" });
  await withFetch(
    (url, init) => (url === AGENT_URL ? schweigen(init) : Promise.resolve(okAntwort(alsAntwortZu(CONVERSATION_DONE_WITH_ANALYSIS, anruf)))),
    async () => {
      const abfrage = anruf.el.abfrageDurchLauf(anruf.id);
      assert.equal(await gefragt.promise, KONTO.apiKey);
      steuereTestUhr({ art: "vorstellen", ms: ZEHN_SEKUNDEN_MS - EINE_MILLISEKUNDE });
      assert.equal((await anruf.lies()).status, "active");
      steuereTestUhr({ art: "vorstellen", ms: EINE_MILLISEKUNDE });
      await abfrage;
      await warteBis(t, { quellen: [anruf.abrechnung] }, () => anruf.abgerechnet);
    },
  );
  const call = await anruf.lies();
  assert.equal(call.status, "completed");
  assert.equal(call.transcript.length, 2);
  assert.equal(call.elDetectorCounts.stimmenAnzahl, undefined);
});
