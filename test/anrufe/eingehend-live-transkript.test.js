import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER, NICHT_ERREICHT_FRIST_MS } from "../../src/begriffe/anrufe.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, mcpPost, readToolResult, seedCall, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { TELNYX_FEHLERSERIE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const FRISTEN_TAKT_MS = 20;
const SCHNELLE_ANTWORT_MS = 5;
const LANGSAMER_ALS_DER_ABFRAGETAKT_MS = 150;
const HTTP_OK = 200;
const EINMAL = 1;
const WEITERE_ABRUFE = 3;
const AGENT_ID = "agent_eingehend_live";
const OWNER_NAME = "Jonas Beispiel";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const MCP_TOKEN = "t-eingehend-live-transkript";
const SPRACHE = "en";
const SEKUNDEN_JE_MS = 1000;
const AENDERUNG = "aenderung";
const LANGE_HER_S = Math.ceil(NICHT_ERREICHT_FRIST_MS / SEKUNDEN_JE_MS) + 60;

const ZEILEN = [
  { role: "agent", message: "Hello, this is Hermes, the AI assistant. How can I help?" },
  { role: "user", message: "Hi" },
  { role: "agent", message: "Sure, I can take a message." },
];
const SICHTBAR = [
  { role: "agent", text: ZEILEN[0].message },
  { role: "counterparty", text: ZEILEN[1].message },
  { role: "agent", text: ZEILEN[2].message },
];

const gespraech = (status, zeilen, dauerS = 0) => ({
  status,
  transcript: zeilen,
  analysis: status === "done" ? { call_successful: "success", transcript_summary: "Message taken." } : null,
  metadata: { call_duration_secs: dauerS, phone_call: { direction: "inbound", call_id: "sip_eingehend_live" } },
});

function verzoegert(ms, fn) {
  const signal = AbortSignal.timeout(ms);
  signal.addEventListener("abort", fn, { once: true });
}

const GESPRAECH_PFAD = /\/v1\/convai\/conversations\/(conv_[a-z0-9]+)/;

function neuesGespraech() {
  const stand = { antwort: gespraech("in-progress", []), httpStatus: HTTP_OK, vorab: [], verzoegerungMs: SCHNELLE_ANTWORT_MS, gets: 0, offen: 0, maxOffen: 0 };
  return Object.assign(stand, {
    setzeAntwort(antwort) {
      Object.assign(stand, { httpStatus: HTTP_OK, antwort });
    },
    setzeFehler(httpStatus) {
      Object.assign(stand, { httpStatus, antwort: { detail: { status: "not_found", message: `erfundener Fehler ${httpStatus}` } } });
    },
  });
}

async function starteAnbieter() {
  const gespraeche = new Map();
  const auflegeAnfragen = [];
  const ereignisse = new EventEmitter();
  const melde = () => ereignisse.emit(AENDERUNG);
  const server = http.createServer((req, res) => {
    req.resume();
    const stand = req.method === "GET" && gespraeche.get(GESPRAECH_PFAD.exec(req.url)?.[1]);
    const [httpStatus, antwort] = stand ? (stand.vorab.shift() ?? [stand.httpStatus, stand.antwort]) : [HTTP_OK, {}];
    const senden = () => {
      res.writeHead(httpStatus, { "content-type": "application/json" });
      res.end(JSON.stringify(antwort));
    };
    if (!stand) {
      if (req.method !== "GET") auflegeAnfragen.push(req.url);
      return senden();
    }
    stand.gets += EINMAL;
    stand.offen += EINMAL;
    stand.maxOffen = Math.max(stand.maxOffen, stand.offen);
    melde();
    return verzoegert(stand.verzoegerungMs, () => {
      stand.offen -= EINMAL;
      senden();
      melde();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    ereignisse,
    gespraeche,
    auflegeAnfragen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const AUSGEHENDES_ZIEL = "+491737250000";

function ausgehenderAnruf({ id, streamToken }) {
  const jetzt = isoVor(0);
  return seedCall({
    id,
    direction: "outbound",
    provider: "telnyx",
    from: "+15005550006",
    to: AUSGEHENDES_ZIEL,
    goal: "Termin vereinbaren",
    answeredAt: jetzt,
    startedAt: jetzt,
    maxDurationS: 600,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken,
    ...begruessungszeile("Es geht um Folgendes: Termin vereinbaren."),
  });
}

function eingehenderAnruf({ id, streamToken, abgehobenVorS = 2 }) {
  const [call] = spawnSeedWartenderElCall({ callId: id, bindungsToken: streamToken, answeredVorS: abgehobenVorS }).calls;
  return { ...call, twilioSid: `v3:${id}` };
}

const FAELLE = ["zeilen", "langeher", "ausgehend", "ohnefrist", "abgelehnt", "stoerungenumende", "endemeldung"];
const kennungenVon = (name) => ({ id: `call_${name}`, streamToken: String(FAELLE.indexOf(name)).repeat(32) });
const ANRUFE = {
  zeilen: eingehenderAnruf(kennungenVon("zeilen")),
  langeher: eingehenderAnruf({ ...kennungenVon("langeher"), abgehobenVorS: LANGE_HER_S }),
  ausgehend: ausgehenderAnruf(kennungenVon("ausgehend")),
  ohnefrist: eingehenderAnruf(kennungenVon("ohnefrist")),
  abgelehnt: eingehenderAnruf(kennungenVon("abgelehnt")),
  stoerungenumende: eingehenderAnruf(kennungenVon("stoerungenumende")),
  endemeldung: eingehenderAnruf(kennungenVon("endemeldung")),
};

let srv;
let anbieter;
before(async (t) => {
  anbieter = await starteAnbieter();
  t.after(() => anbieter.close());
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...elInboundInitSpawnEnv(AGENT_ID),
      MCP_AUTH: "token",
      MCP_AUTH_TOKEN: MCP_TOKEN,
      ELEVENLABS_API_BASE: anbieter.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
      FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
      TELNYX_API_KEY: TELNYX_FEHLERSERIE_SCHLUESSEL,
      TELNYX_CONNECTION_ID: "conn_fehlerserie",
      TELNYX_ACCOUNT_SID: "acct_fehlerserie",
      TELNYX_API_BASE: anbieter.url,
    },
    seed: { ...spawnSeedWartenderElCall({ callId: "", bindungsToken: "", answeredVorS: 0 }), calls: Object.values(ANRUFE) },
  });
  t.after(() => srv.stop());
});

function anrufMitGespraech(name) {
  const el = neuesGespraech();
  anbieter.gespraeche.set(`conv_${name}`, el);
  return { call: ANRUFE[name], conversationId: `conv_${name}`, el };
}

async function initPost({ call, conversationId }) {
  const unsereNummer = call.direction === "inbound" ? call.to : call.from;
  const body = { agent_id: AGENT_ID, conversation_id: conversationId, called_number: unsereNummer, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken } };
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify(body),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Init-Webhook bindet den Anruf (${text})`);
  return JSON.parse(text);
}

async function anrufStatus(callId) {
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, MCP_TOKEN, toolCall("get_call_status", { call_id: callId, language: SPRACHE })));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent;
}

async function statusSobald(t, { call }, bedingung) {
  let status;
  const lesen = async () => {
    status = await anrufStatus(call.id);
    return bedingung(status) && status;
  };
  return warteAuf(
    () => `neue Zeilen in get_call_status, zuletzt ${JSON.stringify(status?.last_transcript_lines)}`,
    (signal) => srv.warteBis({ signal }, lesen, [anbieter.ereignisse]),
    t.signal,
  );
}

async function weitereAbrufe(t, el, anzahl = WEITERE_ABRUFE) {
  const ziel = el.gets + anzahl;
  await warteAuf(
    () => `weitere Abrufe des Gespraechs beim Anbieter (${el.gets} Abrufe, erwartet mindestens ${ziel})`,
    (signal) => warteBis({ signal }, { quellen: [anbieter.ereignisse] }, () => el.gets >= ziel),
    t.signal,
  );
}

async function anrufIn(id) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((call) => call.id === id);
}
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
async function buchungen(id) {
  const { rows } = await srv.sql(BUCHUNGEN_SQL, [id]);
  return rows[0].anzahl;
}

const postTelnyxEnde = (callId) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "CallStatus=completed",
  });

const zeilenSichtbar = (t, anruf, anzahl) => statusSobald(t, anruf, (status) => status.last_transcript_lines.length >= anzahl);

test("Eingehend live K1+K2: get_call_status eines laufenden eingehenden Sprachagent-Anrufs zeigt die Zeilen des Gespraechs, neue Zeilen kommen dazu, nichts doppelt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("zeilen");
  const { el, call } = anruf;
  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
  await initPost(anruf);

  const erster = await zeilenSichtbar(t, anruf, 2);
  assert.deepEqual(erster.last_transcript_lines, SICHTBAR.slice(0, 2), "der laufende eingehende Anruf zeigt Begruessung und Antwort mit den Rollen agent und counterparty, bevor Telnyx das Ende meldet");
  assert.equal(erster.status, "in_progress", "der Anruf laeuft noch");

  await weitereAbrufe(t, el);
  assert.deepEqual((await anrufStatus(call.id)).last_transcript_lines, SICHTBAR.slice(0, 2), "bei unveraendertem Stand des Anbieters entsteht keine doppelte Zeile");

  el.setzeAntwort(gespraech("in-progress", ZEILEN));
  const zweiter = await zeilenSichtbar(t, anruf, 3);
  assert.deepEqual(zweiter.last_transcript_lines, SICHTBAR, "genau die neue dritte Zeile kommt dazu");
  await weitereAbrufe(t, el);
  assert.deepEqual((await anrufStatus(call.id)).last_transcript_lines, SICHTBAR, "auch danach keine doppelte Zeile");
});

test("Eingehend live K3: solange der Anbieter in-progress meldet, bleibt der eingehende Anruf aktiv und ungebucht, auch ueber die Nicht-erreicht-Frist hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("langeher");
  const { el } = anruf;
  el.setzeAntwort(gespraech("in-progress", []));
  await initPost(anruf);
  await weitereAbrufe(t, el);

  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 1)));
  const status = await zeilenSichtbar(t, anruf, 1);
  assert.deepEqual(status.last_transcript_lines, SICHTBAR.slice(0, 1), "der Anruf wird abgefragt und zeigt die erste Zeile");
  await weitereAbrufe(t, el);

  const call = await anrufIn(anruf.call.id);
  assert.equal(call.status, "active", `der Anruf ist nach ${LANGE_HER_S} s noch aktiv, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
  assert.equal(call.endedAt ?? null, null, "kein Ende");
  assert.equal(call.billedAt ?? null, null, "keine Buchung");
  assert.equal(await buchungen(call.id), 0);
});

test("Eingehend live K5: Init fuer einen ausgehenden Sprachagent-Anruf bleibt wie heute, nie mehr als ein offener Abruf beim Anbieter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("ausgehend");
  const { el } = anruf;
  el.verzoegerungMs = LANGSAMER_ALS_DER_ABFRAGETAKT_MS;
  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));

  const antwort = await initPost(anruf);
  await setzeFrist(srv.sql, { callId: anruf.call.id, art: "abfrage", inZeit: "0 seconds" });

  assert.equal(antwort.type, "conversation_initiation_client_data");
  assert.equal(antwort.dynamic_variables.objective, "Termin vereinbaren", "die Init-Antwort fuer den ausgehenden Anruf ist die des Anrufstarts");
  await weitereAbrufe(t, el);
  assert.equal(el.maxOffen, EINMAL, `nie mehr als ein offener Abruf beim Anbieter gleichzeitig (gesehen: ${el.maxOffen})`);
  const call = await anrufIn(anruf.call.id);
  assert.equal(call.status, "active");
  assert.deepEqual(call.transcript.map((zeile) => zeile.text), ZEILEN.slice(0, 2).map((zeile) => zeile.message), "jede Zeile genau einmal");
});

test("Eingehend live K6: kann Hermes die Abfrage-Frist nicht speichern, bekommt der Anrufer trotzdem die normale Begruessung, und der Anruf bleibt gebunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("ohnefrist");
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_frist", bei: "INSERT", wenn: `NEW.call_id = '${anruf.call.id}' AND NEW.art = 'abfrage'` });

  const antwort = await initPost(anruf);
  await stoerung.beheben();

  assert.equal(antwort.conversation_config_override.agent.first_message, LOCALES.de.inboundEroeffnung(OWNER_NAME), "normale Begruessung in der Sprache des Kunden");
  const { status, elevenlabsConversationId } = await anrufIn(anruf.call.id);
  assert.deepEqual({ status, elevenlabsConversationId }, { status: "active", elevenlabsConversationId: anruf.conversationId });
});

const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE = 8;

async function abrufeOderEnde(t, { call, el }, anzahl) {
  const ziel = el.gets + anzahl;
  const genugOderBeendet = async () => el.gets >= ziel || (await anrufIn(call.id)).status !== "active";
  await warteAuf(
    () => `weitere Abrufe des Gespraechs trotz Fehlern (${el.gets} Abrufe, erwartet mindestens ${ziel})`,
    (signal) => srv.warteBis({ signal }, genugOderBeendet, [anbieter.ereignisse]),
    t.signal,
  );
  return ziel;
}

async function laeuftWeiter(callId, wann) {
  const call = await anrufIn(callId);
  assert.deepEqual(anbieter.auflegeAnfragen.filter((pfad) => pfad.includes(callId)), [], `${wann}: Hermes legt dem Anrufer beim Traeger nicht auf`);
  assert.equal(call.status, "active", `${wann}: der eingehende Anruf laeuft weiter, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
  assert.equal(call.endedAt ?? null, null, `${wann}: kein Ende`);
  assert.equal(call.billedAt ?? null, null, `${wann}: keine Buchung`);
  assert.equal(await buchungen(callId), 0, `${wann}: kein usage_event`);
}

test("Eingehend live K7 (401, API-Schluessel abgelehnt): dauerhafte Abruffehler beim Anbieter legen einem laufenden eingehenden Anrufer nicht auf, spaetere Zeilen erscheinen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("abgelehnt");
  const { el, call } = anruf;
  el.setzeFehler(HTTP_UNAUTHORIZED);
  await initPost(anruf);
  const ziel = await abrufeOderEnde(t, anruf, FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE);
  await laeuftWeiter(call.id, `nach ${el.gets} Abrufen mit 401, Telnyx hat kein Ende gemeldet`);
  assert.ok(el.gets >= ziel, `Hermes fragt trotz der Fehler weiter ab (${el.gets} Abrufe, erwartet mindestens ${ziel})`);

  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
  const status = await zeilenSichtbar(t, anruf, 2);
  assert.deepEqual(status.last_transcript_lines, SICHTBAR.slice(0, 2), "liefert der Anbieter wieder, erscheinen die Zeilen");
  await laeuftWeiter(call.id, "nachdem der Anbieter wieder liefert");
});

test("Eingehend live K7: Abruffehler vor und nach der Telnyx-Endemeldung lassen den Anruf nicht als gescheitert enden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("stoerungenumende");
  const { el } = anruf;
  el.setzeFehler(HTTP_NOT_FOUND);
  await initPost(anruf);
  await abrufeOderEnde(t, anruf, FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE);
  await laeuftWeiter(anruf.call.id, `Vorbedingung: nach ${el.gets} Abrufen mit 404 waehrend des Gespraechs`);

  const meldung = await postTelnyxEnde(anruf.call.id);
  assert.equal(meldung.status, HTTP_OK);
  await meldung.text();
  el.vorab.push([HTTP_NOT_FOUND, { detail: { status: "not_found", message: "noch nicht abrufbar" } }]);
  el.setzeAntwort(gespraech("done", ZEILEN, 30));
  await srv.warteBis(t, async () => Boolean((await anrufIn(anruf.call.id)).endedAt));
  const call = await anrufIn(anruf.call.id);
  assert.equal(call.status, "completed", `der Anruf endet regulaer, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
  assert.equal(await buchungen(call.id), EINMAL, "genau eine Buchung");
});

test("Eingehend live K4: Telnyx-Ende und danach done vom Anbieter: genau ein Abschluss und eine Buchung, Ende ist die Telnyx-Endemeldung, danach kein Transkript", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = anrufMitGespraech("endemeldung");
  const { el } = anruf;
  const { id } = anruf.call;
  el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
  await initPost(anruf);
  const laufend = await zeilenSichtbar(t, anruf, 2);
  assert.deepEqual(laufend.last_transcript_lines, SICHTBAR.slice(0, 2), "Vorbedingung: der Verlauf ist schon waehrend des Gespraechs sichtbar");

  const meldung = await postTelnyxEnde(id);
  assert.equal(meldung.status, HTTP_OK);
  await meldung.text();
  await srv.warteBis(t, async () => Boolean((await anrufIn(id)).billedAt));
  const call = await anrufIn(id);
  assert.equal(call.status, "completed", "der Anruf endet mit der Telnyx-Endemeldung, obwohl der Anbieter noch in-progress meldet");
  assert.equal(await buchungen(id), EINMAL, "genau eine Buchung");

  el.setzeAntwort(gespraech("done", ZEILEN, 30));
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  await srv.warteBis(t, async () => (await anrufIn(id)).transcript.length === 0);

  const zweiteMeldung = await postTelnyxEnde(id);
  await zweiteMeldung.text();
  await srv.hintergrund.abwarten();
  const danach = await anrufIn(id);
  assert.deepEqual([danach.status, danach.endedAt, danach.billedAt], [call.status, call.endedAt, call.billedAt], "kein zweiter Abschluss");
  assert.equal(await buchungen(id), EINMAL, "auch danach genau eine Buchung");
  assert.deepEqual(danach.transcript, [], "nach dem Abschluss ist das Transkript geloescht");
  assert.deepEqual((await anrufStatus(id)).last_transcript_lines, []);
});
