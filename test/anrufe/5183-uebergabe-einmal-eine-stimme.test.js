import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";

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
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const TENANT_ID = seedCall().tenantId;
const VERWAISTE_TENANT_ID = "tenant_5183_verwaist";
const HOECHSTDAUER_S = 7200;
const LEITUNGSPLATZ_SQL = "SELECT 1 FROM leitungsplatz WHERE call_id = $1";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const NUMMER_PRAEFIX = "+4915112392";
const EINMAL = 1;
const AUDIO_BYTES = 200_000;
const APP_ID = "cc_app_5183";
const AGENT_ID = "agent_5183";
const PUBLIC_URL = "https://agent.test";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const EIGENE_NUMMER = "+4915112392999";

const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);

let zaehler = 0;

function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: `v3:ob-5183-${(zaehler += EINMAL)}`, result: "ok" } }));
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
      ereignisse.emit("aenderung", "attrappe");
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

const ABSENDER = "+15005550006";
const verwaist = (nummer, extra) =>
  seedCall({
    id: `call_5183_${nummer}`,
    tenantId: VERWAISTE_TENANT_ID,
    maxDurationS: HOECHSTDAUER_S,
    from: ABSENDER,
    to: extra.to,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: new Date().toISOString(),
    callControlId: calleeVon(`call_5183_${nummer}`),
    elCallControlId: elVon(`call_5183_${nummer}`),
    streamToken: String(nummer).padStart(12, "0"),
    ...extra,
  });
const VERWAISTE = {
  gleicheSprache: verwaist(1, { to: "+491737250001", ...begruessungszeile("Es geht um Folgendes: Testziel.") }),
  andereSprache: verwaist(2, { to: "+33142685300", language: "ar", ...begruessungszeile("Here's what I'm calling about: Testziel.") }),
};

const INHABER = { status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME };

const umgebung = {};

async function starteDienst() {
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    OWNER_SELF_CALL_ENABLED: "true",
    OWNER_SELF_CALL_TENANT_IDS: TENANT_ID,
    TELNYX_CALL_CONTROL_APP_ID: APP_ID,
    ELEVENLABS_API_KEY: "test-key-5183",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_5183",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-5183",
    TELNYX_CONNECTION_ID: "conn_5183",
    TELNYX_ACCOUNT_SID: "acct_5183",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL,
  };
  const seed = seedState({
    tenants: [
      { id: TENANT_ID, ...INHABER, privateNumber: EIGENE_NUMMER },
      { id: VERWAISTE_TENANT_ID, ...INHABER, ...kontingentSaat() },
    ],
    calls: Object.values(VERWAISTE),
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  await starteDienst();
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const anrufIn = async (id) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === id);
};

function sende(callId, typ, bein = calleeVon(callId)) {
  const payload = { call_control_id: bein };
  const roh = JSON.stringify({ data: { id: `evt-5183-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}
const sprachAnfragen = () => umgebung.attrappe.anfragen.filter((anfrage) => anfrage.path.startsWith("/v1/text-to-speech/"));

async function neuerAnruf(extra = {}) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag(extra.objective ?? "Termin am Donnerstag vereinbaren", extra.language), ...extra }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  return (await antwort.json()).callId;
}

async function init(call) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: `conv_5183_${(zaehler += EINMAL)}`,
      called_number: call.from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    }),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.clone().text());
  return antwort.json();
}

const elBeinGewaehlt = (callId) =>
  umgebung.attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId));

async function beideLeitungenAuflegen(t, callId) {
  const { srv, attrappe } = umgebung;
  await sende(callId, "call.hangup");
  if (elBeinGewaehlt(callId)) {
    await srv.warteBis(t, () => aktionen(attrappe, elVon(callId), "hangup").length > 0, [attrappe.ereignisse]);
    await sende(callId, "call.hangup", elVon(callId));
  }
  await srv.warteBis(t, async () => (await srv.sql(LEITUNGSPLATZ_SQL, [callId])).rows.length === 0);
}

async function angenommenerAnruf(t, extra) {
  const { srv, attrappe } = umgebung;
  const bisher = sprachAnfragen().length;
  const callId = await neuerAnruf(extra);
  t.after(() => beideLeitungenAuflegen(t, callId));
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await srv.warteBis(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length > 0, [attrappe.ereignisse]);
  await srv.warteBis(t, () => elBeinGewaehlt(callId), [attrappe.ereignisse]);
  return { callId, ansagen: () => sprachAnfragen().slice(bisher) };
}

const FAELLE = [
  ["Dritter, en", {}],
  ["Dritter, de", { language: "de" }],
  ["Dritter, fr", { language: "fr" }],
  ["Besitzer, en", { to: EIGENE_NUMMER }],
  ["Besitzer, de", { to: EIGENE_NUMMER, language: "de" }],
  ["Besitzer, fr", { to: EIGENE_NUMMER, language: "fr" }],
];
const stimmeVon = (anfrage) => anfrage.path.split("/")[3];

for (const [fall, extra] of FAELLE) {
  test(`5183-K1/K2: ${fall} -> der Angerufene hoert die Eroeffnung genau einmal, und der Agent spricht mit derselben Stimme weiter`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { callId, ansagen } = await angenommenerAnruf(t, extra);
    const anruf = await anrufIn(callId);
    assert.equal(anruf.calleeIsOwner, extra.to === EIGENE_NUMMER, "nur der Anruf an die eigene Nummer gilt als Anruf beim Besitzer");
    const antwort = await init(anruf);
    assert.equal(ansagen().length, EINMAL, "die Eroeffnung wird genau einmal vertont");
    assert.equal(aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length, EINMAL, "die Eroeffnung wird genau einmal abgespielt");
    const [ansage] = ansagen();
    const { text: gesprochen } = koerper(ansage);
    const { conversation_config_override: override, dynamic_variables: variablen } = antwort;
    assert.ok(gesprochen.length > 0);
    assert.equal(override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
    assert.equal(variablen.eroeffnung, "", "nach dem Vorspann hat der Agent keine Eroeffnung mehr zu sprechen");
    assert.equal(variablen.eroeffnung_gesagt, gesprochen, "der Agent kennt den Satz, den der Angerufene gehoert hat");
    const vorspannStimme = stimmeVon(ansage);
    assert.ok(vorspannStimme.length > 0);
    assert.equal(override.tts.voice_id, vorspannStimme, "Vorspann und Agent sprechen mit derselben Stimme");
  });
}

test("5183-K3: ohne Vorspann tragen eroeffnung und eroeffnung_gesagt die Eroeffnung in jeder Sprache, bei Dritten gibt es kein first_message, und die Offenlegung steht vor der ersten Frage", async () => {
  const gleiche = await init(VERWAISTE.gleicheSprache);
  assert.equal(gleiche.dynamic_variables.eroeffnung_gesagt, gleiche.dynamic_variables.eroeffnung);
  assert.match(gleiche.dynamic_variables.eroeffnung, /^Hallo, .*KI-Assistent von Jonas Beispiel/);
  assert.equal(gleiche.conversation_config_override.agent.first_message, undefined);
  const andere = await init(VERWAISTE.andereSprache);
  assert.equal(andere.conversation_config_override.agent.first_message, undefined, "bei Dritten spricht der Agent die Eroeffnung aus der Variable, nicht aus first_message");
  assert.equal(
    andere.dynamic_variables.eroeffnung,
    "Hello, this is Hermes. Here's what I'm calling about: Testziel – I am the AI assistant of Jonas Beispiel, and I will summarise this conversation for Jonas.",
    "ohne Uebersetzung fuer ar gelten die englischen festen Saetze im Dritt-Satz",
  );
  assert.equal(andere.dynamic_variables.eroeffnung_gesagt, andere.dynamic_variables.eroeffnung);
});

async function eroeffnungFuer(t, { to, objective }) {
  const { callId, ansagen } = await angenommenerAnruf(t, { to, objective });
  const antwort = await init(await anrufIn(callId));
  const { conversation_config_override: override, dynamic_variables: variablen } = antwort;
  const gehoert = ansagen().map((ansage) => koerper(ansage).text);
  const abgespielt = aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length;
  await beideLeitungenAuflegen(t, callId);
  return { callId, gehoert, abgespielt, ersteNachricht: override.agent.first_message, gesagt: variablen.eroeffnung_gesagt, agentWeiss: JSON.stringify(antwort) };
}

test("5183-K4: zwei Anrufe nacheinander an dieselbe Nummer mit verschiedenem Anlass -> jeder hoert seine Eroeffnung genau einmal, und der Agent kennt nur den eigenen Anlass", { timeout: ZEITGRENZE_MS }, async (t) => {
  const to = `${NUMMER_PRAEFIX}777`;
  const zahnarzt = await eroeffnungFuer(t, { to, objective: "Zahnarzttermin am Montag verschieben" });
  const blumen = await eroeffnungFuer(t, { to, objective: "Blumen fuer Freitag bestellen" });
  assert.notEqual(blumen.callId, zahnarzt.callId);
  for (const { anruf, eigener, fremder } of [
    { anruf: zahnarzt, eigener: /zahnarzt/i, fremder: /blumen/i },
    { anruf: blumen, eigener: /blumen/i, fremder: /zahnarzt/i },
  ]) {
    assert.equal(anruf.gehoert.length, EINMAL, "die Eroeffnung wird genau einmal vertont");
    assert.equal(anruf.abgespielt, EINMAL, "die Eroeffnung wird genau einmal abgespielt");
    assert.match(anruf.gehoert[0], eigener, "der Angerufene hoert den Anlass seines Anrufs");
    assert.equal(anruf.ersteNachricht, "", "der Agent wiederholt die Eroeffnung nicht");
    assert.equal(anruf.gesagt, anruf.gehoert[0], "der Agent kennt den Satz, den der Angerufene gehoert hat");
    assert.doesNotMatch(anruf.agentWeiss, fremder, "der Agent erfaehrt nichts vom Anlass des anderen Anrufs");
  }
});
