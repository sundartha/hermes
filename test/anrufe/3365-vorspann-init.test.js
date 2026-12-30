import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  begruessungszeile,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { calleeVon, elVon, meldePfad } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const VERWAISTE_TENANT_ID = "tenant_3365_h4_verwaist";
const HOECHSTDAUER_S = 7200;
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const ENDE_SPERRE_FUNKTION_SQL = `CREATE FUNCTION ende_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ende gesperrt'; END $$`;
const endeSperreSql = (callId) =>
  `CREATE TRIGGER ende_gesperrt BEFORE UPDATE OF status ON call FOR EACH ROW WHEN (NEW.status <> 'active' AND NEW.id = '${callId}') EXECUTE FUNCTION ende_gesperrt()`;
const ENDE_SPERRE_WEG_SQL = "DROP FUNCTION IF EXISTS ende_gesperrt() CASCADE";
const LEITUNGSPLATZ_SQL = "SELECT 1 FROM leitungsplatz WHERE call_id = $1";
const ZEITGRENZE_MS = 120_000;
const NUMMER_PRAEFIX = "+4915112391";
const EINMAL = 1;
const AUDIO_BYTES = 200_000;
const APP_ID = "cc_app_3365_h4";
const AGENT_ID = "agent_3365_h4";
const PUBLIC_URL = "https://agent.test";
const FERTIG = "completed";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const ABSENDER = "+15005550006";
const ANGERUFENER = "+491737250001";
const KENNUNG_MENGE = 6;

const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge");
const aufleger = (attrappe, callId) => [aktionen(attrappe, calleeVon(callId), "hangup").length, aktionen(attrappe, elVon(callId), "hangup").length];

const hangupFehler = new Set();

function beantworte({ req, res }, anfrage) {
  if (req.url.endsWith("/actions/hangup") && [...hangupFehler].some((bein) => req.url.includes(bein))) {
    res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
  }
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-3b2a", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const verwaist = (nummer, extra = {}) =>
  seedCall({
    id: `call_3365_h4_${nummer}`,
    tenantId: VERWAISTE_TENANT_ID,
    maxDurationS: HOECHSTDAUER_S,
    from: ABSENDER,
    to: ANGERUFENER,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: new Date().toISOString(),
    callControlId: calleeVon(`call_3365_h4_${nummer}`),
    elCallControlId: elVon(`call_3365_h4_${nummer}`),
    streamToken: String(nummer).padStart(KENNUNG_MENGE * 2, "0"),
    ...extra,
  });

const VERWAISTE = {
  aufbau: verwaist(1),
  aufbauNurCallee: verwaist(2, { elCallControlId: undefined }),
  bruecke: verwaist(3, { bridgedAt: new Date().toISOString() }),
  bruecke2: verwaist(4, { bridgedAt: new Date().toISOString() }),
  bruecke3: verwaist(5, { bridgedAt: new Date().toISOString() }),
  fremd: verwaist(6, begruessungszeile("Es geht um Folgendes: Testziel.")),
  unbekannt: verwaist(7),
  ohneBein: verwaist(8, { elCallControlId: null }),
  hangupFehler: verwaist(9),
  speicherFehler: verwaist(10),
};

const INHABER = { status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME };

const umgebung = {};

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: APP_ID,
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_h4",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL,
  };
  const seed = seedState({
    tenants: [
      { id: TENANT_ID, ...INHABER },
      { id: VERWAISTE_TENANT_ID, ...INHABER, ...kontingentSaat() },
    ],
    calls: Object.values(VERWAISTE),
  });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;
const server = () => umgebung.srv;
const anrufIn = async (id) => (await server().leseSpeicher()).calls.find((eintrag) => eintrag.id === id);

function sende(callId, typ, { bein = calleeVon(callId), status, pfad = meldePfad(callId, bein) } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-h4-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}
const sprachAnfragen = () => umgebung.attrappe.anfragen.filter((anfrage) => anfrage.path.startsWith("/v1/text-to-speech/"));
const logZeile = (grund, callId) => `[el-vorspann] rueckfall grund=${grund} call=${callId}`;
const verarbeitet = () => abrufMitFrist(`${umgebung.srv.localUrl}/healthz`);

async function neuerAnruf(extra = {}) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag("Termin am Donnerstag vereinbaren", extra.language), ...extra }),
  });
  return (await antwort.json()).callId;
}

async function init(call, extra = {}) {
  const body = {
    agent_id: AGENT_ID,
    conversation_id: `conv_h4_${(zaehler += EINMAL)}`,
    called_number: call.from,
    sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    ...extra,
  };
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify(body),
  });
  return { status: antwort.status, json: await antwort.json() };
}

async function beideLeitungenAuflegen(t, callId) {
  await sende(callId, "call.hangup");
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await umgebung.srv.warteBis(t, async () => {
    const { rows: belegt } = await umgebung.srv.sql(LEITUNGSPLATZ_SQL, [callId]);
    return belegt.length === 0;
  });
}

async function angenommenerAnruf(t, extra) {
  const { attrappe, srv } = umgebung;
  const callId = await neuerAnruf(extra);
  assert.ok(callId, "der Anruf wurde nicht angenommen");
  t.after(() => beideLeitungenAuflegen(t, callId));
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await srv.warteBis(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL, [attrappe.ereignisse]);
  await srv.warteBis(t, () => attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId)), [attrappe.ereignisse]);
  await srv.warteBis(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));
  return callId;
}


test("3365-K21: Init eines Vorspann-Anrufs -> first_message leer, eroeffnung_gesagt = gesprochener Vorspann-Text", { timeout: ZEITGRENZE_MS }, async (t) => {
  const bisher = sprachAnfragen().length;
  const callId = await angenommenerAnruf(t, { language: "en" });
  const [ansage] = sprachAnfragen().slice(bisher);
  const { text: gesprochen } = koerper(ansage);
  assert.ok(gesprochen.includes("AI assistant"), gesprochen);
  const antwort = await init(await anrufIn(callId));
  assert.equal(antwort.status, HTTP_OK);
  const { conversation_config_override: override, dynamic_variables: variablen } = antwort.json;
  const { agent } = override;
  assert.equal(agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  assert.equal(agent.language, "en");
  assert.deepEqual(Object.keys(agent).sort(), ["first_message", "language"]);
  assert.equal(typeof override.tts.voice_id, "string");
  assert.equal(variablen.eroeffnung_gesagt, gesprochen);
  assert.equal(variablen.objective, "Termin am Donnerstag vereinbaren");
});

test("3365-K21: Init eines Anrufs ohne Vorspann-Zustand -> eroeffnung_gesagt ist die erste Nachricht des Agenten", async () => {
  const antwort = await init(VERWAISTE.fremd);
  assert.equal(antwort.status, HTTP_OK);
  const { conversation_config_override: override, dynamic_variables: variablen } = antwort.json;
  assert.ok(variablen.eroeffnung);
  assert.equal(variablen.eroeffnung_gesagt, variablen.eroeffnung);
  assert.equal(override.agent.first_message, undefined);
  assert.equal(variablen.objective, "Testziel");
});

const ereignisse = ["call.answered", "call.playback.ended"];
const EREIGNISSE_IM_AUFBAU = 3;

test("3365-K20: Aufbauphase ohne Prozesszustand -> beide bekannten Beine aufgelegt, Logzeile zustand_fehlt, keine Wiedergabe, keine Bruecke, Anruf beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.aufbau.id;
  assert.equal((await sende(callId, ereignisse[0])).status, HTTP_OK);
  await srv.warteBis(t, () => aufleger(attrappe, callId).join() === "1,1", [attrappe.ereignisse]);
  await srv.warteBis(t, () => srv.stdout.includes(logZeile("zustand_fehlt", callId)));
  await srv.warteBis(t, async () => (await anrufIn(callId)).status === "failed");
  assert.equal((await anrufIn(callId)).failureReason, "zustand_fehlt");
  assert.equal(aktionen(attrappe, calleeVon(callId), "playback_start").length, 0);
  assert.equal(bruecken(attrappe, callId).length, 0);
  await sende(callId, ereignisse[1], { status: FERTIG });
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await srv.warteBis(t, () => srv.stdout.split(`[vorspann] verarbeitet {"callId":"${callId}"`).length - 1 === EREIGNISSE_IM_AUFBAU);
  assert.deepEqual(aufleger(attrappe, callId), [2, 2], "jede Leitung, die sich nach dem Ende noch meldet, wird aufgelegt");
  assert.equal(bruecken(attrappe, callId).length, 0);
});

test("3365-K20: Aufbauphase mit nur einem bekannten Bein -> nur dieses aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.aufbauNurCallee.id;
  await sende(callId, "call.hangup", { bein: elVon(callId), pfad: meldePfad(callId, calleeVon(callId)) });
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal((await anrufIn(callId)).status, "active");
  await sende(callId, ereignisse[0]);
  await srv.warteBis(t, () => aufleger(attrappe, callId).join() === "1,0", [attrappe.ereignisse]);
  await srv.warteBis(t, async () => (await anrufIn(callId)).status === "failed");
});

test("3365-K20: nach der Bruecke ohne Prozesszustand -> Antwort-Ereignisse werden ignoriert", async () => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.bruecke.id;
  for (const typ of ereignisse) await sende(callId, typ, { status: FERTIG });
  await sende(callId, "call.answered", { bein: elVon(callId) });
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal(bruecken(attrappe, callId).length, 0);
  assert.equal((await anrufIn(callId)).status, "active");
  assert.ok(!srv.stdout.includes(logZeile("zustand_fehlt", callId)));
});

test("3365-K20: nach der Bruecke legt die Gegenstelle auf -> EL-Bein aufgelegt, Anruf completed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.bruecke2.id;
  await sende(callId, "call.hangup");
  await srv.warteBis(t, () => aufleger(attrappe, callId).join() === "0,1", [attrappe.ereignisse]);
  await srv.warteBis(t, async () => (await anrufIn(callId)).status === "completed");
  assert.ok(!(await anrufIn(callId)).failureReason);
  assert.ok(!(await anrufIn(callId)).elFallbackAt);
});

test("3365-K20: nach der Bruecke legt das EL-Bein auf -> Angerufener aufgelegt, Anruf completed ohne Vermerk", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.bruecke3.id;
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await srv.warteBis(t, () => aufleger(attrappe, callId).join() === "1,0", [attrappe.ereignisse]);
  await srv.warteBis(t, async () => (await anrufIn(callId)).status === "completed");
  assert.ok(!(await anrufIn(callId)).failureReason);
  assert.ok(!(await anrufIn(callId)).elFallbackAt);
});

test("3365-K20: Ereignis eines fremden Beins ohne Zustand -> ignoriert", async () => {
  const { attrappe } = umgebung;
  const callId = VERWAISTE.fremd.id;
  await sende(callId, "call.answered", { bein: "cc_fremd" });
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal((await anrufIn(callId)).status, "active");
});

test("3365-K20: Ereignis ohne bekannten Typ ohne Zustand -> ignoriert", async () => {
  const { attrappe } = umgebung;
  const callId = VERWAISTE.unbekannt.id;
  await sende(callId, "call.cost");
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal((await anrufIn(callId)).status, "active");
});

test("3365-K20: Ereignis ohne Beinkennung ohne Zustand -> ignoriert", async () => {
  const { attrappe } = umgebung;
  const callId = VERWAISTE.ohneBein.id;
  await sende(callId, ereignisse[0], { bein: null });
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal((await anrufIn(callId)).status, "active");
});

test("3365-K20: scheitert das Auflegen eines Beins ohne Zustand -> Fehler im Log, Anruf trotzdem beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = umgebung;
  const callId = VERWAISTE.hangupFehler.id;
  hangupFehler.add(calleeVon(callId));
  try {
    await sende(callId, ereignisse[0]);
    await srv.warteBis(t, () => srv.stdout.includes(`[el-vorspann] nachlauf fehlgeschlagen call=${callId}:`));
  } finally {
    hangupFehler.delete(calleeVon(callId));
  }
  await srv.warteBis(t, async () => (await anrufIn(callId)).status === "failed");
});

test("3365-K20: scheitert das Speichern des Endes ohne Zustand -> Fehler im Log, beide Beine trotzdem aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe, srv } = umgebung;
  const callId = VERWAISTE.speicherFehler.id;
  t.after(() => srv.sql(ENDE_SPERRE_WEG_SQL));
  await srv.sql(ENDE_SPERRE_FUNKTION_SQL);
  await srv.sql(endeSperreSql(callId));
  await sende(callId, ereignisse[0]);
  await srv.warteBis(t, () => aufleger(attrappe, callId).join() === "1,1", [attrappe.ereignisse]);
  await srv.warteBis(t, () => srv.stdout.includes(`[el-vorspann] ereignis fehlgeschlagen call=${callId}:`));
});

test("3365-K20: Ereignis eines fremden Beins bei vorhandenem Zustand -> ignoriert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { attrappe } = umgebung;
  const callId = await angenommenerAnruf(t);
  await sende(callId, "call.hangup", { bein: "cc_fremd" });
  await verarbeitet();
  assert.deepEqual(aufleger(attrappe, callId), [0, 0]);
  assert.equal((await anrufIn(callId)).status, "active");
});
