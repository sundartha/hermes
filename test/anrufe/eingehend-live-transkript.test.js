import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { test } from "node:test";
import express from "express";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER, NICHT_ERREICHT_FRIST_MS } from "../../src/begriffe/anrufe.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { INIT_WEBHOOK_TOKEN_MIN_LENGTH } from "../../src/begriffe/inbound-path-decision.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { makeElevenLabsInitWebhookRoutes } from "../../src/anrufe/routen/webhooks-elevenlabs-init.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, mcpPost, readToolResult, seedCall, toolCall } from "../helpers.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { TRAEGER_SID, baueInitZustand, elInboundInitSpawnEnv, initBindungsKoerper, isoVor, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { TELNYX_FEHLERSERIE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 100;
const FRISTEN_TAKT_MS = 40;
const ANBIETER_VERZOEGERUNG_MS = 150;
const HTTP_OK = 200;
const EINMAL = 1;
const WEITERE_ABRUFE = 4;
const AGENT_ID = "agent_eingehend_live";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const MCP_TOKEN = "t-eingehend-live-transkript";
const CONV_ID = "conv_eingehend_live";
const EINGEHEND_ID = "call_eingehend_live";
const BINDUNGS_TOKEN = "0".repeat(32);
const SPRACHE = "en";
const SEKUNDEN_JE_MS = 1000;
const AENDERUNG = "aenderung";
const ZWEIMAL = 2;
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
  conversation_id: CONV_ID,
  status,
  transcript: zeilen,
  analysis: status === "done" ? { call_successful: "success", transcript_summary: "Message taken." } : null,
  metadata: { call_duration_secs: dauerS, phone_call: { direction: "inbound", call_id: "sip_eingehend_live" } },
});

function verzoegert(ms, fn) {
  const signal = AbortSignal.timeout(ms);
  signal.addEventListener("abort", fn, { once: true });
}

async function starteLangsamenAnbieter() {
  const anbieter = {
    antwort: gespraech("in-progress", []),
    httpStatus: HTTP_OK,
    vorab: [],
    gets: 0,
    offen: 0,
    maxOffen: 0,
    fremdeAnfragen: [],
    ereignisse: new EventEmitter(),
  };
  const melde = () => anbieter.ereignisse.emit(AENDERUNG);
  const server = http.createServer((req, res) => {
    req.resume();
    const istGespraech = req.method === "GET" && req.url.includes(CONV_ID);
    if (!istGespraech) anbieter.fremdeAnfragen.push(`${req.method} ${req.url}`);
    const [httpStatus, antwort] = istGespraech ? (anbieter.vorab.shift() ?? [anbieter.httpStatus, anbieter.antwort]) : [HTTP_OK, {}];
    const senden = () => {
      res.writeHead(httpStatus, { "content-type": "application/json" });
      res.end(JSON.stringify(antwort));
    };
    if (!istGespraech) return senden();
    anbieter.gets += EINMAL;
    anbieter.offen += EINMAL;
    anbieter.maxOffen = Math.max(anbieter.maxOffen, anbieter.offen);
    melde();
    return verzoegert(ANBIETER_VERZOEGERUNG_MS, () => {
      anbieter.offen -= EINMAL;
      senden();
      melde();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  anbieter.url = `http://127.0.0.1:${server.address().port}`;
  anbieter.setzeAntwort = (antwort) => {
    anbieter.httpStatus = HTTP_OK;
    anbieter.antwort = antwort;
  };
  anbieter.setzeFehler = (httpStatus) => {
    anbieter.httpStatus = httpStatus;
    anbieter.antwort = { detail: { status: "not_found", message: `erfundener Fehler ${httpStatus}` } };
  };
  anbieter.close = () => new Promise((resolve) => server.close(resolve));
  return anbieter;
}

const wartenderEingehenderAnruf = (answeredVorS) =>
  spawnSeedWartenderElCall({ callId: EINGEHEND_ID, bindungsToken: BINDUNGS_TOKEN, answeredVorS });

async function mitHermes({ seed, env = () => ({}) }, lauf) {
  const el = await starteLangsamenAnbieter();
  try {
    const srv = await starteHermesAufPglite({
      env: {
        ...elInboundInitSpawnEnv(AGENT_ID),
        MCP_AUTH: "token",
        MCP_AUTH_TOKEN: MCP_TOKEN,
        ELEVENLABS_API_BASE: el.url,
        ELEVENLABS_API_KEY: "test-key",
        ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
        FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
        ...env(el),
      },
      seed,
    });
    try {
      await lauf({ srv, el });
    } finally {
      await srv.stop();
    }
  } finally {
    await el.close();
  }
}

async function initPost(srv, { streamToken, direction, from, to }) {
  const unsereNummer = direction === "inbound" ? to : from;
  const body = { agent_id: AGENT_ID, conversation_id: CONV_ID, called_number: unsereNummer, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: streamToken } };
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify(body),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Init-Webhook bindet den Anruf (${text})`);
  return JSON.parse(text);
}

async function anrufStatus(srv, callId = EINGEHEND_ID) {
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, MCP_TOKEN, toolCall("get_call_status", { call_id: callId, language: SPRACHE })));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent;
}

async function statusSobald(t, { srv, el }, bedingung) {
  let status;
  const lesen = async () => {
    status = await anrufStatus(srv);
    return bedingung(status) && status;
  };
  return warteAuf(
    () => `neue Zeilen in get_call_status, zuletzt ${JSON.stringify(status?.last_transcript_lines)}`,
    (signal) => srv.warteBis({ signal }, lesen, [el.ereignisse]),
    t.signal,
  );
}

async function weitereAbrufe(t, el, anzahl = WEITERE_ABRUFE) {
  const ziel = el.gets + anzahl;
  await warteAuf(
    () => `weitere Abrufe des Gespraechs beim Anbieter (${el.gets} Abrufe, erwartet mindestens ${ziel})`,
    (signal) => warteBis({ signal }, { quellen: [el.ereignisse] }, () => el.gets >= ziel),
    t.signal,
  );
}

async function anrufIn(srv, id = EINGEHEND_ID) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((call) => call.id === id);
}
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
async function buchungen(srv, id = EINGEHEND_ID) {
  const { rows } = await srv.sql(BUCHUNGEN_SQL, [id]);
  return rows[0].anzahl;
}

const postTelnyxEnde = (srv) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${EINGEHEND_ID}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "CallStatus=completed",
  });

test("Eingehend live K1+K2: get_call_status eines laufenden eingehenden Sprachagent-Anrufs zeigt die Zeilen des Gespraechs, neue Zeilen kommen dazu, nichts doppelt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = wartenderEingehenderAnruf(2);
  await mitHermes({ seed }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
    await initPost(srv, seed.calls[0]);

    const erster = await statusSobald(t, { srv, el }, (status) => status.last_transcript_lines.length >= 2);
    assert.deepEqual(erster.last_transcript_lines, SICHTBAR.slice(0, 2), "der laufende eingehende Anruf zeigt Begruessung und Antwort mit den Rollen agent und counterparty, bevor Telnyx das Ende meldet");
    assert.equal(erster.status, "in_progress", "der Anruf laeuft noch");

    await weitereAbrufe(t, el);
    assert.deepEqual((await anrufStatus(srv)).last_transcript_lines, SICHTBAR.slice(0, 2), "bei unveraendertem Stand des Anbieters entsteht keine doppelte Zeile");

    el.setzeAntwort(gespraech("in-progress", ZEILEN));
    const zweiter = await statusSobald(t, { srv, el }, (status) => status.last_transcript_lines.length >= 3);
    assert.deepEqual(zweiter.last_transcript_lines, SICHTBAR, "genau die neue dritte Zeile kommt dazu");
    await weitereAbrufe(t, el);
    assert.deepEqual((await anrufStatus(srv)).last_transcript_lines, SICHTBAR, "auch danach keine doppelte Zeile");
  });
});

test("Eingehend live K3: solange der Anbieter in-progress meldet, bleibt der eingehende Anruf aktiv und ungebucht, auch ueber die Nicht-erreicht-Frist hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = wartenderEingehenderAnruf(LANGE_HER_S);
  await mitHermes({ seed }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", []));
    await initPost(srv, seed.calls[0]);
    await weitereAbrufe(t, el);

    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 1)));
    const status = await statusSobald(t, { srv, el }, (stand) => stand.last_transcript_lines.length >= 1);
    assert.deepEqual(status.last_transcript_lines, SICHTBAR.slice(0, 1), "der Anruf wird abgefragt und zeigt die erste Zeile");
    await weitereAbrufe(t, el);

    const call = await anrufIn(srv);
    assert.equal(call.status, "active", `der Anruf ist nach ${LANGE_HER_S} s noch aktiv, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
    assert.equal(call.endedAt ?? null, null, "kein Ende");
    assert.equal(call.billedAt ?? null, null, "keine Buchung");
    assert.equal(await buchungen(srv), 0);
  });
});

test("Eingehend live K4: Telnyx-Ende und danach done vom Anbieter: genau ein Abschluss und eine Buchung, Ende ist die Telnyx-Endemeldung, danach kein Transkript", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = wartenderEingehenderAnruf(2);
  await mitHermes({ seed }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
    await initPost(srv, seed.calls[0]);
    const laufend = await statusSobald(t, { srv, el }, (status) => status.last_transcript_lines.length >= 2);
    assert.deepEqual(laufend.last_transcript_lines, SICHTBAR.slice(0, 2), "Vorbedingung: der Verlauf ist schon waehrend des Gespraechs sichtbar");

    const meldung = await postTelnyxEnde(srv);
    assert.equal(meldung.status, HTTP_OK);
    await meldung.text();
    await srv.warteBis(t, async () => Boolean((await anrufIn(srv)).elNachlaufStartedAt));
    const traegerEnde = (await anrufIn(srv)).elNachlaufStartedAt;

    el.setzeAntwort(gespraech("done", ZEILEN, 30));
    await srv.warteBis(t, async () => Boolean((await anrufIn(srv)).billedAt));
    const call = await anrufIn(srv);
    assert.equal(call.status, "completed");
    assert.equal(call.endedAt, traegerEnde, "Ende ist der Zeitpunkt der Telnyx-Endemeldung");
    assert.equal(await buchungen(srv), EINMAL, "genau eine Buchung");
    assert.equal(srv.stdout.split("[el-inbound] nachlauf gestartet").length - 1, EINMAL, "genau ein Nachlauf");

    const zweiteMeldung = await postTelnyxEnde(srv);
    await zweiteMeldung.text();
    await srv.warteBis(t, () => srv.stdout.split("[voice/status]").length > ZWEIMAL);
    const danach = await anrufIn(srv);
    assert.deepEqual([danach.status, danach.endedAt, danach.billedAt], [call.status, call.endedAt, call.billedAt], "kein zweiter Abschluss");
    assert.equal(await buchungen(srv), EINMAL, "auch danach genau eine Buchung");
    assert.deepEqual(danach.transcript, [], "nach dem Abschluss ist das Transkript geloescht");
    assert.deepEqual((await anrufStatus(srv)).last_transcript_lines, []);
  });
});

const AUSGEHEND_ID = "call_ausgehend_live";
const AUSGEHEND_TOKEN = "1".repeat(32);

test("Eingehend live K5: Init fuer einen ausgehenden Sprachagent-Anruf bleibt wie heute, nie mehr als ein offener Abruf beim Anbieter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const jetzt = isoVor(0);
  const ausgehend = seedCall({
    id: AUSGEHEND_ID,
    direction: "outbound",
    provider: "telnyx",
    from: "+15005550006",
    to: "+491737250000",
    goal: "Termin vereinbaren",
    answeredAt: jetzt,
    startedAt: jetzt,
    maxDurationS: 600,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: AUSGEHEND_TOKEN,
    fristAbfrageAt: jetzt,
    ...begruessungszeile("Es geht um Folgendes: Termin vereinbaren."),
  });
  const basis = wartenderEingehenderAnruf(2);
  const seed = { ...basis, calls: [ausgehend] };
  await mitHermes({ seed }, async ({ srv, el }) => {
    el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
    const antwort = await initPost(srv, ausgehend);
    assert.equal(antwort.type, "conversation_initiation_client_data");
    assert.equal(antwort.dynamic_variables.objective, "Termin vereinbaren", "die Init-Antwort fuer den ausgehenden Anruf ist die des Anrufstarts");
    await weitereAbrufe(t, el);
    assert.equal(el.maxOffen, EINMAL, `nie mehr als ein offener Abruf beim Anbieter gleichzeitig (gesehen: ${el.maxOffen})`);
    const call = await anrufIn(srv, AUSGEHEND_ID);
    assert.equal(call.status, "active");
    assert.deepEqual(call.transcript.map((zeile) => zeile.text), ZEILEN.slice(0, 2).map((zeile) => zeile.message), "jede Zeile genau einmal");
  });
});

const INIT_TOKEN_IN_PROZESS = "i".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const OWNER_NAME = "Jonas Beispiel";
const eingehendConfig = {
  voice: {
    elevenLabsInbound: {
      enabled: true,
      tenantIds: [BOOTSTRAP_TENANT_ID],
      sipUser: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER,
      sipPassword: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD,
      initWebhookToken: INIT_TOKEN_IN_PROZESS,
    },
    elevenLabsOutbound: { agentId: AGENT_ID },
  },
  telnyx: { telnyxElevenLabs: { voiceId: "" } },
};

test("Eingehend live K6: scheitert das Setzen der Abfrage-Frist, antwortet der Init-Webhook trotzdem 200 mit der normalen Begruessung, eine Log-Zeile nennt den Anruf, der Anruf bleibt gebunden", async (t) => {
  const { call, store } = baueInitZustand();
  const versuche = [];
  store.setzeAbfrageFrist = async (frist) => {
    versuche.push(frist);
    throw new Error("speicher nicht erreichbar");
  };
  const fehlerZeilen = [];
  t.mock.method(console, "error", (...teile) => {
    fehlerZeilen.push(teile.map(String).join(" "));
  });
  const app = express();
  app.use(express.json());
  app.use(makeElevenLabsInitWebhookRoutes({ store, config: eingehendConfig, bridges: { clearDeadlines: () => {} } }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN_IN_PROZESS },
      body: JSON.stringify(initBindungsKoerper({ bindung: call.streamToken, agentId: AGENT_ID, conversationId: CONV_ID })),
    });
    const text = await res.text();
    assert.equal(res.status, HTTP_OK, text);
    const { agent } = JSON.parse(text).conversation_config_override;
    assert.equal(agent.first_message, LOCALES.en.inboundEroeffnung(OWNER_NAME), "normale englische Begruessung");
    assert.equal(versuche.length, EINMAL, "der Init-Webhook versucht genau einmal, die Abfrage-Frist des eingehenden Anrufs zu setzen");
    assert.equal(versuche[0].callId, call.id);
    assert.equal(versuche[0].tenantId, BOOTSTRAP_TENANT_ID);
    assert.ok(!Number.isNaN(Date.parse(versuche[0].faelligAt)), `die Frist hat einen Zeitpunkt: ${versuche[0].faelligAt}`);
    assert.ok(fehlerZeilen.some((zeile) => zeile.includes(call.id)), `eine Log-Zeile nennt den Anruf: ${JSON.stringify(fehlerZeilen)}`);
    const gebunden = store.load().calls.find((eintrag) => eintrag.id === call.id);
    assert.equal(gebunden.status, "active");
    assert.equal(gebunden.elevenlabsConversationId, CONV_ID);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE = 8;
const DAUERHAFTE_FEHLER = [
  { fall: "Gespraech beim Anbieter noch nicht abrufbar", httpStatus: HTTP_NOT_FOUND },
  { fall: "API-Schluessel abgelehnt", httpStatus: HTTP_UNAUTHORIZED },
];
const traegerEnv = (el) => ({
  TELNYX_API_KEY: TELNYX_FEHLERSERIE_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_fehlerserie",
  TELNYX_ACCOUNT_SID: "acct_fehlerserie",
  TELNYX_API_BASE: el.url,
});
const auflegeAnfragen = (el) => el.fremdeAnfragen.filter((anfrage) => !anfrage.startsWith("GET ") && (anfrage.includes(TRAEGER_SID) || anfrage.includes("hangup")));

async function abrufeOderEnde(t, { srv, el }, anzahl) {
  const ziel = el.gets + anzahl;
  const genugOderBeendet = async () => el.gets >= ziel || (await anrufIn(srv)).status !== "active";
  await warteAuf(
    () => `weitere Abrufe des Gespraechs trotz Fehlern (${el.gets} Abrufe, erwartet mindestens ${ziel})`,
    (signal) => srv.warteBis({ signal }, genugOderBeendet, [el.ereignisse]),
    t.signal,
  );
  return ziel;
}

async function laeuftWeiter(srv, el, wann) {
  const call = await anrufIn(srv);
  assert.deepEqual(auflegeAnfragen(el), [], `${wann}: Hermes legt dem Anrufer beim Traeger nicht auf`);
  assert.equal(call.status, "active", `${wann}: der eingehende Anruf laeuft weiter, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
  assert.equal(call.endedAt ?? null, null, `${wann}: kein Ende`);
  assert.equal(call.billedAt ?? null, null, `${wann}: keine Buchung`);
  assert.equal(await buchungen(srv), 0, `${wann}: kein usage_event`);
}

for (const { fall, httpStatus } of DAUERHAFTE_FEHLER) {
  test(`Eingehend live K7 (${httpStatus}, ${fall}): dauerhafte Abruffehler beim Anbieter legen einem laufenden eingehenden Anrufer nicht auf, spaetere Zeilen erscheinen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const seed = wartenderEingehenderAnruf(2);
    await mitHermes({ seed, env: traegerEnv }, async ({ srv, el }) => {
      el.setzeFehler(httpStatus);
      await initPost(srv, seed.calls[0]);
      const ziel = await abrufeOderEnde(t, { srv, el }, FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE);
      await laeuftWeiter(srv, el, `nach ${el.gets} Abrufen mit ${httpStatus}, Telnyx hat kein Ende gemeldet`);
      assert.ok(el.gets >= ziel, `Hermes fragt trotz der Fehler weiter ab (${el.gets} Abrufe, erwartet mindestens ${ziel})`);

      el.setzeAntwort(gespraech("in-progress", ZEILEN.slice(0, 2)));
      const status = await statusSobald(t, { srv, el }, (stand) => stand.last_transcript_lines.length >= 2);
      assert.deepEqual(status.last_transcript_lines, SICHTBAR.slice(0, 2), "liefert der Anbieter wieder, erscheinen die Zeilen");
      await laeuftWeiter(srv, el, "nachdem der Anbieter wieder liefert");
    });
  });
}

test("Eingehend live K7: Abruffehler vor der Telnyx-Endemeldung zaehlen im Nachlauf nicht mit, ein einzelner 404 danach beendet den Anruf nicht als gescheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = wartenderEingehenderAnruf(2);
  await mitHermes({ seed, env: traegerEnv }, async ({ srv, el }) => {
    el.setzeFehler(HTTP_NOT_FOUND);
    await initPost(srv, seed.calls[0]);
    await abrufeOderEnde(t, { srv, el }, FEHLANTWORTEN_WEIT_UEBER_JEDER_FEHLERSERIE);
    await laeuftWeiter(srv, el, `Vorbedingung: nach ${el.gets} Abrufen mit 404 waehrend des Gespraechs`);

    const meldung = await postTelnyxEnde(srv);
    assert.equal(meldung.status, HTTP_OK);
    await meldung.text();
    el.vorab.push([HTTP_NOT_FOUND, { detail: { status: "not_found", message: "noch nicht abrufbar" } }]);
    el.setzeAntwort(gespraech("done", ZEILEN, 30));
    await srv.warteBis(t, async () => Boolean((await anrufIn(srv)).endedAt));
    const call = await anrufIn(srv);
    assert.equal(call.status, "completed", `nach dem Telnyx-Ende beginnt die Fehlerserie neu, der Anruf endet regulaer, nicht ${call.status} (${call.failureReason ?? "ohne Grund"})`);
    assert.equal(call.endedAt, call.elNachlaufStartedAt, "Ende ist die Telnyx-Endemeldung");
    assert.equal(await buchungen(srv), EINMAL, "genau eine Buchung");
  });
});
