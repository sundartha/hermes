import { test } from "node:test";
import assert from "node:assert/strict";

import { starteAnbieterServer } from ".././gemeinsam/anbieter-attrappe.mjs";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import {
  EL_BINDING_AFTER_ANSWER_MS,
  EL_BRIDGE_START_DEADLINE_MS,
  EL_DIAL_RING_TIMEOUT_S,
  EL_RUECKFALL_QUELLE,
  elRueckfallUrl,
  elUebergabeDirektiven,
} from "../../src/anrufe/eingang.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { ELEVENLABS_HOECHSTDAUER_S, ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { DIRECTIVE, hangup, say } from "../../src/begriffe/directives.ts";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { CONVERSATION_DONE_WITH_ANALYSIS } from ".././fixtures/elevenlabs-conversations.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  makeTelnyxSigner,
  normalizeIncomingTexml,
  nowSeconds,
  postTelnyxIncoming,
  seedCall,
  seedWithTelnyxNumber,
} from ".././helpers.js";
import { CONV_ID, INBOUND_FROM, isoVor, starteAnbieterAttrappe } from ".././_iel-inbound-harness.js";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { sprachcodeNachVorgabe, textDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { MEHRERE_MANDANTEN_ENV, nummerAnKundenOhneRestminuten } from "../helpers/kunde-ohne-restminuten.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVER_ERROR = 500;
const EL_INBOUND = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
const PUBLIC_URL = "https://agent.test";
const BINDUNGS_TOKEN = "0123456789abcdef0123456789abcdef";
const TEST_MAX_DAUER_S = 900;
const BEGRUESSUNGSLAUT_URL = `${PUBLIC_URL}/brand/hermes-begruessungslaut.wav`;
const SIP_USER = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER;
const SIP_PASSWORD = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD;
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const AGENT_ID = "agent_b8";
const CALL_SID = "CAielb8";
const OWNER_NAME = "Jonas";
const EINMAL = 1;
const ZWEIMAL = 2;
const ALT_GEBUNDEN_S = 10;
const SCHNELLER_POLL_MS = 100;
const FRIST_UEBERSCHRITTEN_MS = EL_BRIDGE_START_DEADLINE_MS + MS_PER_SECOND;
const HANGUP_XML = `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
const LEERES_DOKUMENT_XML = `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`;

const EL_AN_ENV = Object.freeze({
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});

const XML_PRAEFIX = `<?xml version="1.0" encoding="UTF-8"?><Response>`;
const XML_SUFFIX = "</Response>";

function dialOeffnung({ callerId, timeLimitS, audioUrl }) {
  const fuellung = audioUrl ? ` audioUrl="${audioUrl}"` : "";
  return `<Dial${fuellung} callerId="${callerId}" timeout="${EL_DIAL_RING_TIMEOUT_S}" timeLimit="${timeLimitS}">`;
}

function uebergabeCall(extra = {}) {
  return { id: "call_b8", to: TELNYX_TEST_TENANT_NUMBER, streamToken: BINDUNGS_TOKEN, maxDurationS: TEST_MAX_DAUER_S, ...extra };
}

function uebergabe({ call = uebergabeCall() } = {}) {
  return elUebergabeDirektiven({
    call,
    zugang: { username: SIP_USER, password: SIP_PASSWORD },
    publicUrl: PUBLIC_URL,
  });
}

test("IEL-B8-4: elUebergabeDirektiven - Dial/Sip als erstes Verb, Redirect dial_ende; so gerendert", () => {
  const call = uebergabeCall();
  const directives = uebergabe({ call });
  const [dial, umleitung] = directives;
  assert.deepEqual(directives.map((directive) => directive.kind), [DIRECTIVE.DIAL_SIP, DIRECTIVE.REDIRECT]);
  assert.equal(dial.callerId, call.to);
  assert.equal(dial.uri, `sip:${call.to}@sip.rtc.elevenlabs.io:5060;transport=tcp?${EL_CALL_BINDING_SIP_HEADER}=${BINDUNGS_TOKEN}`);
  assert.equal(dial.timeoutS, EL_DIAL_RING_TIMEOUT_S);
  assert.equal(dial.statusCallbackUrl, `${PUBLIC_URL}/voice/el-bein?callId=${call.id}`);
  assert.equal(umleitung.url, `${PUBLIC_URL}${elRueckfallUrl({ callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE })}`);

  const erwartet =
    `${XML_PRAEFIX}${dialOeffnung({ callerId: call.to, timeLimitS: TEST_MAX_DAUER_S })}` +
    `<Sip username="${SIP_USER}" password="${SIP_PASSWORD}" statusCallback="${PUBLIC_URL}/voice/el-bein?callId=${call.id}" statusCallbackEvent="answered">` +
    `${dial.uri}</Sip></Dial>` +
    `<Redirect method="POST">${PUBLIC_URL}/voice/el-rueckfall?callId=${call.id}&amp;quelle=dial_ende</Redirect>${XML_SUFFIX}`;
  assert.equal(renderDirectives(directives), erwartet);
});

test("IEL-B8-6: timeLimitS folgt maxDurationS des Calls, ohne Wert dem ElevenLabs-Hoechstwert", () => {
  assert.equal(uebergabe()[0].timeLimitS, TEST_MAX_DAUER_S);
  assert.equal(uebergabe({ call: uebergabeCall({ maxDurationS: null }) })[0].timeLimitS, ELEVENLABS_HOECHSTDAUER_S);
});

test("IEL-B8-7: Klingelfrist und innere Frist enden vor der aeusseren Frist", () => {
  assert.ok(EL_DIAL_RING_TIMEOUT_S * MS_PER_SECOND < EL_BRIDGE_START_DEADLINE_MS);
  assert.ok(EL_BINDING_AFTER_ANSWER_MS < EL_BRIDGE_START_DEADLINE_MS);
});

const ANRUFZEILEN_SQL = `SELECT c.id, c.stream_token, c.max_duration_s, c.cost_profile, c.el_fallback_at, c.failure_reason,
    c.billed_at, c.summary, c.inbox_entry_at, c.elevenlabs_conversation_id,
    (SELECT count(*)::int FROM transcript_segment t WHERE t.call_id = c.id) AS transkript_zeilen
  FROM call c ORDER BY c.seq`;

const anrufAusZeile = (zeile) => ({
  id: zeile.id,
  streamToken: zeile.stream_token,
  maxDurationS: zeile.max_duration_s,
  costProfile: zeile.cost_profile,
  elFallbackAt: zeile.el_fallback_at,
  failureReason: zeile.failure_reason,
  billedAt: zeile.billed_at,
  summary: zeile.summary,
  inboxEntryAt: zeile.inbox_entry_at,
  elevenlabsConversationId: zeile.elevenlabs_conversation_id,
  transkriptZeilen: zeile.transkript_zeilen,
});

async function anrufZeilen(srv) {
  const { rows } = await srv.sql(ANRUFZEILEN_SQL);
  return rows.map(anrufAusZeile);
}

function anrufeSobald(srv, t, bedingung) {
  return srv.warteBis(t, async () => {
    const anrufe = await anrufZeilen(srv);
    return bedingung(anrufe) && anrufe;
  });
}

const callsOf = async (srv) => (await srv.leseSpeicher()).calls;
const einzigerCall = async (srv, t) => (await anrufeSobald(srv, t, (anrufe) => anrufe.length === EINMAL))[0];
const bindungsTokenAus = (texml) => texml.match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))[1];

async function mitServer({ env = {}, seed }, run) {
  const srv = await starteHermesAufTestdatenbank({ env, seed });
  try {
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

async function incomingText(srv, options = {}) {
  const res = await postTelnyxIncoming(srv, { callSid: CALL_SID, ...options });
  assert.equal(res.status, HTTP_OK);
  return res.text();
}

function initAnfrage(srv, token) {
  return abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: CONV_ID,
      called_number: TELNYX_TEST_TENANT_NUMBER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token },
    }),
  });
}

function postVoice(srv, { pfad, body = {} }) {
  return abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", body: new URLSearchParams(body) });
}

const rueckfallPfad = (callId, quelle) => (quelle === undefined ? `/voice/el-rueckfall?callId=${callId}` : `${elRueckfallUrl({ callId, quelle })}`);

async function postRueckfall(srv, { callId, quelle }) {
  const res = await postVoice(srv, { pfad: rueckfallPfad(callId, quelle) });
  assert.equal(res.status, HTTP_OK);
  return res.text();
}

test("IEL-B8-12: Schalter an + gepinnt - Dial/Sip als erstes Verb, Redirect dial_ende; Profil, kein Transkript, kein Passwort im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ env: EL_AN_ENV, seed: seedWithTelnyxNumber() }, async (srv) => {
    const roh = await incomingText(srv);
    const call = await einzigerCall(srv, t);
    const texml = normalizeIncomingTexml(roh).replace(/X-Hermes-Call-Binding=[0-9a-f]{32}/, "X-Hermes-Call-Binding=<token>");
    const erwartet =
      `${XML_PRAEFIX}${dialOeffnung({ callerId: TELNYX_TEST_TENANT_NUMBER, timeLimitS: call.maxDurationS, audioUrl: BEGRUESSUNGSLAUT_URL })}` +
      `<Sip username="${SIP_USER}" password="${SIP_PASSWORD}" statusCallback="${PUBLIC_URL}/voice/el-bein?callId=call_X" statusCallbackEvent="answered">` +
      `sip:${TELNYX_TEST_TENANT_NUMBER}@sip.rtc.elevenlabs.io:5060;transport=tcp?X-Hermes-Call-Binding=<token></Sip></Dial>` +
      `<Redirect method="POST">${PUBLIC_URL}/voice/el-rueckfall?callId=call_X&amp;quelle=dial_ende</Redirect>${XML_SUFFIX}`;
    assert.equal(texml, erwartet);
    assert.ok(roh.startsWith(`${XML_PRAEFIX}<Dial`), "erstes Verb ist der Dial");
    for (const sprechVerb of ["<Say", "<Play", "<Gather"]) assert.ok(!roh.includes(sprechVerb), sprechVerb);
    assert.equal(bindungsTokenAus(roh), call.streamToken);

    await srv.warteBis(t, () => srv.stdout.includes(call.id));
    assert.ok(!srv.stdout.includes(SIP_PASSWORD), "das SIP-Passwort steht nie im Log");
    assert.equal(call.costProfile, EL_INBOUND);
    assert.equal(call.transkriptZeilen, 0);
    assert.equal(call.elFallbackAt, null);
  });
});

function kundeOhneRestminutenSeed() {
  const bestand = seedWithTelnyxNumber();
  bestand.tenants[0].ownerName = OWNER_NAME;
  return nummerAnKundenOhneRestminuten(bestand, TELNYX_TEST_TENANT_NUMBER, { ownerName: OWNER_NAME });
}

test("IEL-B8-14: die Sicherungen vor der Weiche greifen auch mit Schalter an - Restminuten und unbekannte Nummer", async (ctx) => {
  await mitServer({ env: { ...EL_AN_ENV, ...MEHRERE_MANDANTEN_ENV }, seed: kundeOhneRestminutenSeed() }, async (srv) => {
    await ctx.test("IEL-B8-14a: Kunde ohne Restminuten -> Ansage + Hangup, kein Dial, kein Call", async () => {
      const texml = await incomingText(srv);
      assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `englische Absage ohne Restminuten: ${texml}`);
      assert.ok(texml.includes("<Hangup/>"));
      assert.ok(!texml.includes("<Dial"));
      assert.equal((await callsOf(srv)).length, 0);
    });
    await ctx.test("IEL-B8-14b: To unbekannt -> nicht erreichbar, kein Dial", async () => {
      const texml = await incomingText(srv, { callSid: "CAielb8unbekannt", to: "+4915299999999" });
      assert.ok(texml.includes(LOCALES.en.nummerNichtErreichbar), `englische Ansage fuer eine unbekannte Nummer: ${texml}`);
      assert.ok(!texml.includes("<Dial"));
    });
  });
});

function signierterUmschlag(signer, felder) {
  const body = new URLSearchParams(felder).toString();
  const ts = String(nowSeconds());
  return {
    body,
    headers: { "Content-Type": "application/x-www-form-urlencoded", "telnyx-signature-ed25519": signer.sign(ts, body), "telnyx-timestamp": ts },
  };
}

test("IEL-B8-15: beide Routen liegen hinter der Ed25519-Signaturpruefung - unsigniert 403, signiert 200", async () => {
  const signer = makeTelnyxSigner();
  const env = { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 };
  await mitServer({ env }, async (srv) => {
    for (const pfad of ["/voice/el-rueckfall?callId=x&quelle=frist", "/voice/el-bein?callId=x"]) {
      const res = await postVoice(srv, { pfad, body: { CallStatus: "answered" } });
      assert.equal(res.status, HTTP_FORBIDDEN, pfad);
    }

    const rueckfall = signierterUmschlag(signer, { CallSid: CALL_SID });
    const signiertRueckfall = await abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=x&quelle=frist`, { method: "POST", ...rueckfall });
    assert.equal(signiertRueckfall.status, HTTP_OK);
    assert.equal(await signiertRueckfall.text(), HANGUP_XML);
    const bein = signierterUmschlag(signer, { CallStatus: "answered" });
    const signiertBein = await abrufMitFrist(`${srv.localUrl}/voice/el-bein?callId=x`, { method: "POST", ...bein });
    assert.equal(signiertBein.status, HTTP_OK);
  });
});

const RUECKFALL = Object.freeze({ wartet: "call_b8_rueckfall" });
const BEIN = Object.freeze({
  klingelt: "call_b8_klingelt",
  abgeschlossen: "call_b8_abgeschlossen",
  gebunden: "call_b8_gebunden",
  beendet: "call_b8_beendet",
  angenommen: "call_b8_angenommen",
  imGespraech: "call_b8_im_gespraech",
});

function elAnruf(id, extra = {}) {
  const jetzt = new Date().toISOString();
  return seedCall({ id, direction: "inbound", provider: "telnyx", from: INBOUND_FROM, to: TELNYX_TEST_TENANT_NUMBER, language: "de", answeredAt: jetzt, startedAt: jetzt, maxDurationS: TEST_MAX_DAUER_S, costProfile: EL_INBOUND, ...extra });
}

const uebergabeSeed = () => ({
  ...seedWithTelnyxNumber(),
  calls: [
    elAnruf(RUECKFALL.wartet),
    elAnruf(BEIN.klingelt),
    elAnruf(BEIN.abgeschlossen),
    elAnruf(BEIN.gebunden, { elevenlabsConversationId: CONV_ID, elBoundAt: new Date().toISOString() }),
    elAnruf(BEIN.beendet, { status: "completed" }),
    elAnruf(BEIN.angenommen),
    elAnruf(BEIN.imGespraech),
  ],
});

const fehlersatzTexml = () => renderDirectives([say(LOCALES.de.inboundFehlersatz(OWNER_NAME), LOCALES.de.voiceProfile), hangup()]);

async function bindungsfristen(srv) {
  const { rows } = await srv.sql("SELECT call_id, faellig_um::text FROM anruf_frist WHERE art = 'uebergabe' AND call_id = ANY($1) ORDER BY call_id", [Object.values(BEIN)]);
  return Object.fromEntries(rows.map((zeile) => [zeile.call_id, zeile.faellig_um]));
}

const postBein = async (srv, callId, status) => assert.equal((await postVoice(srv, { pfad: `/voice/el-bein?callId=${callId}`, body: { CallStatus: status } })).status, HTTP_OK);

test("Uebergabe eines eingehenden Anrufs an ElevenLabs", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await mitServer({ seed: uebergabeSeed() }, async (srv) => {
    await ctx.test("IEL-B8-16: scheitert die Uebergabe, hoert der Anrufer den Fehlersatz; eine Wiederholung bekommt dieselbe Antwort, der Ablauf der Frist danach legt auf", async () => {
      const callId = RUECKFALL.wartet;
      const erste = await postRueckfall(srv, { callId, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(erste, fehlersatzTexml());
      await srv.hintergrund.abwarten();
      const { elFallbackAt, failureReason, transkriptZeilen } = (await anrufZeilen(srv)).find(({ id }) => id === callId);
      assert.deepEqual({ vermerkt: elFallbackAt !== null, failureReason, transkriptZeilen }, { vermerkt: true, failureReason: "el_uebergabe_gescheitert", transkriptZeilen: 0 });

      assert.equal(await postRueckfall(srv, { callId, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE }), erste);
      assert.equal(await postRueckfall(srv, { callId, quelle: EL_RUECKFALL_QUELLE.FRIST }), HANGUP_XML);
    });

    await ctx.test("IEL-B8-11: erst wenn ElevenLabs abhebt und noch kein Gespraech gebunden ist, laeuft die Frist fuer die Bindung", { timeout: ZEITGRENZE_MS }, async (t) => {
      await postBein(srv, BEIN.klingelt, "ringing");
      await postBein(srv, BEIN.abgeschlossen, "completed");
      await postBein(srv, BEIN.gebunden, "answered");
      await postBein(srv, BEIN.beendet, "answered");
      await postBein(srv, "call_unbekannt", "answered");
      await postBein(srv, BEIN.angenommen, "answered");
      await postBein(srv, BEIN.imGespraech, "in-progress");
      const fristen = await srv.warteBis(t, async () => {
        const gesetzt = await bindungsfristen(srv);
        return gesetzt[BEIN.angenommen] && gesetzt[BEIN.imGespraech] && gesetzt;
      });
      assert.deepEqual(Object.keys(fristen), [BEIN.angenommen, BEIN.imGespraech]);

      await postBein(srv, BEIN.angenommen, "answered");
      await srv.hintergrund.abwarten();
      assert.deepEqual(await bindungsfristen(srv), fristen, "eine wiederholte Zustellung verlaengert die Frist nicht");
    });
  });
});

async function anrufSpaltenSetzen(srv, t, spalten) {
  const { id } = await einzigerCall(srv, t);
  const namen = Object.keys(spalten);
  const zuweisungen = namen.map((name, index) => `${name} = $${index + 2}`).join(", ");
  const { rows } = await srv.sql(`UPDATE call SET ${zuweisungen} WHERE id = $1 RETURNING id`, [id, ...Object.values(spalten)]);
  if (rows.length !== EINMAL) throw new Error(`Testaufbau: Anruf ${id} nicht bearbeitet`);
  return id;
}

async function mitNeustart({ env, vorbereiten, bearbeiten = async () => {} }, run) {
  let srv = await starteHermesAufTestdatenbank({ env, seed: seedWithTelnyxNumber() });
  try {
    await vorbereiten(srv);
    srv = await srv.neustart();
    await bearbeiten(srv);
    return await run(srv);
  } finally {
    await srv.stop();
  }
}

test("IEL-B8-17: IE4 - Wiederholung von /voice/incoming nach Neustart bekommt fuer das uebergebene Bein ein leeres Dokument", async () => {
  await mitNeustart({ env: EL_AN_ENV, vorbereiten: (srv) => incomingText(srv) }, async (srv) => {
    const texml = await incomingText(srv);
    assert.equal(texml, LEERES_DOKUMENT_XML);
    assert.equal((await callsOf(srv)).length, EINMAL);
  });
});

async function bindeUeberInit(srv) {
  const token = bindungsTokenAus(await incomingText(srv));
  const init = await initAnfrage(srv, token);
  assert.equal(init.status, HTTP_OK, await init.clone().text());
  return init.json();
}

const ZWEITER_CALL_SID = "CAielb8zwei";

test("IEL-B8-18: E19 - die Erstantwort synthetisiert nichts; der Fehlersatz spricht in der Stimme, die die Init-Antwort als tts.voice_id sendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteAnbieterAttrappe();
  const env = { ...EL_AN_ENV, ELEVENLABS_PLAY_TTS_ENABLED: "true", ELEVENLABS_API_KEY: "test", ELEVENLABS_API_BASE: attrappe.url, ELEVENLABS_AGENT_ID: AGENT_ID };
  try {
    await mitServer({ env, seed: seedWithTelnyxNumber() }, async (srv) => {
      const antwort = await bindeUeberInit(srv);
      assert.deepEqual(attrappe.ttsStimmen, []);

      await incomingText(srv, { callSid: ZWEITER_CALL_SID });
      const gebundenUndWartend = (anrufe) => anrufe.length === ZWEIMAL && anrufe.some((call) => call.elevenlabsConversationId !== null);
      const wartend = (await anrufeSobald(srv, t, gebundenUndWartend)).find((call) => call.elevenlabsConversationId === null);
      await postRueckfall(srv, { callId: wartend.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(attrappe.ttsStimmen.length, EINMAL);
      assert.equal(attrappe.ttsStimmen[0], antwort.conversation_config_override.tts.voice_id);
    });
  } finally {
    await attrappe.close();
  }
});

async function starteModellAttrappe(text) {
  const { url, anfragen: bodies, close } = await starteAnbieterServer(({ body, res, vermerke }) => {
    vermerke(body);
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_b8", type: "message", role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  return { url, bodies, close };
}

async function mitAttrappen({ modellText, conversation }, run) {
  const attrappe = await starteAnbieterAttrappe();
  const modell = await starteModellAttrappe(modellText);
  if (conversation) attrappe.setzeAntwort(conversation);
  const env = { ...EL_AN_ENV, ELEVENLABS_API_KEY: "test", ELEVENLABS_API_BASE: attrappe.url, ELEVENLABS_AGENT_ID: AGENT_ID, ELEVENLABS_RESULT_POLL_MS: String(SCHNELLER_POLL_MS), ANTHROPIC_BASE_URL: modell.url };
  try {
    return await run({ env, attrappe, modell });
  } finally {
    await attrappe.close();
    await modell.close();
  }
}

const postStatus = (srv, callId) => postVoice(srv, { pfad: `/voice/status?callId=${callId}`, body: { CallStatus: "completed" } });
const MODELL_ZUSAMMENFASSUNG = JSON.stringify({ summary: "B8 ok", actionItems: ["Rueckruf"] });

const HINWEIS_TEILSTRING = "Sie sprechen mit einer KI";
const EINGANGSSPRACHE = "en";

test("IEL-B8-19: Ende-zu-Ende - Uebergabe, Bindung, Carrier-Ende, Zusammenfassung ueber die Anbieter-Zeilen auf Englisch, ohne serverseitige Hinweis-Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAttrappen({ modellText: MODELL_ZUSAMMENFASSUNG, conversation: CONVERSATION_DONE_WITH_ANALYSIS }, async ({ env, modell }) => {
    await mitServer({ env, seed: seedWithTelnyxNumber() }, async (srv) => {
      await bindeUeberInit(srv);
      const { id, elevenlabsConversationId } = await einzigerCall(srv, t);
      assert.equal(elevenlabsConversationId, CONV_ID, "das Gespraech ist an den Anruf gebunden");
      await postStatus(srv, id);
      await srv.warteBis(t, async () => Boolean((await callsOf(srv))[0].billedAt));
      await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
      const fertig = ([eintrag]) => Boolean(eintrag.billedAt && eintrag.summary && eintrag.inboxEntryAt);
      await anrufeSobald(srv, t, fertig);
      const [call] = await callsOf(srv);

      const anbieterZeilen = CONVERSATION_DONE_WITH_ANALYSIS.transcript;
      const zusammenfassungsAnfrage = modell.bodies.find((body) => body.includes(anbieterZeilen[0].message));
      assert.ok(zusammenfassungsAnfrage, "die Zusammenfassung sieht die erste Anbieter-Zeile");
      for (const zeile of anbieterZeilen) assert.ok(zusammenfassungsAnfrage.includes(zeile.message), zeile.message);
      assert.ok(!zusammenfassungsAnfrage.includes(HINWEIS_TEILSTRING), "keine serverseitige Hinweis-Zeile");
      const { system } = JSON.parse(zusammenfassungsAnfrage);
      const systemText = textDerAnweisung(system);
      const englischeVorgabe = LOCALES[EINGANGSSPRACHE].summarySystem(OWNER_NAME);
      assert.ok(
        systemText.startsWith(englischeVorgabe),
        `die Zusammenfassung eines eingehenden Anrufs wird mit der englischen Vorgabe angefordert: ${systemText}`,
      );
      assert.equal(sprachcodeNachVorgabe(system, englischeVorgabe), EINGANGSSPRACHE, "in dieser Sprache wird die Zusammenfassung eines eingehenden Anrufs angefordert");
      assert.equal(call.summary, "B8 ok");
      assert.ok(call.inboxEntryAt);

      await postStatus(srv, id);
      await srv.hintergrund.abwarten();
      assert.equal((await callsOf(srv))[0].billedAt, call.billedAt);
    });
  });
});

test("IEL-B8-20: Neustart waehrend GEBUNDEN - ein laenger laufendes Gespraech wird auf dial_ende aufgelegt, kein Rueckfall", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAttrappen({ modellText: MODELL_ZUSAMMENFASSUNG }, async ({ env }) => {
    const bearbeiten = (srv) => anrufSpaltenSetzen(srv, t, { el_bound_at: isoVor(ALT_GEBUNDEN_S) });
    await mitNeustart({ env, vorbereiten: bindeUeberInit, bearbeiten }, async (srv) => {
      const { id } = await einzigerCall(srv, t);
      const text = await postRueckfall(srv, { callId: id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, HANGUP_XML);
      assert.equal((await callsOf(srv))[0].elFallbackAt, null);
    });
  });
});

async function bindeUndFalleZurueck(srv, t) {
  await bindeUeberInit(srv);
  const { id } = await einzigerCall(srv, t);
  await postRueckfall(srv, { callId: id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
  await anrufeSobald(srv, t, ([call]) => Boolean(call.elFallbackAt));
}

test("IEL-B8-21: Neustart waehrend RUECKFALL - erneute Rueckfall-Zustellung legt auf, kein Ergebnisabruf, Abschluss genau einmal ohne Zusammenfassung und ohne Notification", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAttrappen({ modellText: MODELL_ZUSAMMENFASSUNG }, async ({ env, attrappe, modell }) => {
    await mitNeustart({ env, vorbereiten: (srv) => bindeUndFalleZurueck(srv, t) }, async (srv) => {
      const { id } = await einzigerCall(srv, t);
      await srv.hintergrund.anhalten();
      await srv.hintergrund.starte("fristen");
      await srv.hintergrund.abwarten();
      assert.deepEqual(attrappe.gets(), [], "ein Anruf im Rueckfall wird nach dem Neustart nicht bei ElevenLabs abgefragt");

      assert.equal(await postRueckfall(srv, { callId: id, quelle: EL_RUECKFALL_QUELLE.FRIST }), HANGUP_XML);

      await postStatus(srv, id);
      await srv.hintergrund.abwarten();
      const { calls, notifications } = await srv.leseSpeicher();
      assert.deepEqual({ status: calls[0].status, gebucht: Boolean(calls[0].billedAt) }, { status: "completed", gebucht: true }, "die Endemeldung beendet und bucht den Anruf");
      assert.equal(attrappe.gets().length, 0);
      assert.equal(modell.bodies.length, 0, "keine Zusammenfassung fuer eine gescheiterte Uebergabe");
      assert.equal(notifications.length, 0, "keine Notification fuer eine gescheiterte Uebergabe");
      await postStatus(srv, id);
      await srv.hintergrund.abwarten();
      assert.equal((await callsOf(srv))[0].billedAt, calls[0].billedAt);
    });
  });
});

async function starteTelnyxAttrappe() {
  return starteAnbieterServer((anbieterAnfrage) => {
    const { req, body, res, vermerke } = anbieterAnfrage;
    const form = Object.fromEntries(new URLSearchParams(body));
    vermerke({ method: req.method, pfad: req.url, form });
    res.writeHead(form.Url ? HTTP_SERVER_ERROR : HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ sid: CALL_SID }));
  });
}

test("IEL-B8-22: Neustart waehrend WARTET, abgelaufene Frist - Umleitung scheitert, dann wird aufgelegt (nie Stille)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telnyx = await starteTelnyxAttrappe();
  const env2 = { ...EL_AN_ENV, TELNYX_API_BASE: telnyx.url, TELNYX_API_KEY: "test", TELNYX_ACCOUNT_SID: "acc_b8", FRISTEN_TAKT_MS: "40" };
  const abgehobenAt = new Date(Date.now() - FRIST_UEBERSCHRITTEN_MS).toISOString();
  const bearbeiten = async (srv) => {
    const callId = await anrufSpaltenSetzen(srv, t, { answered_at: abgehobenAt, instanz: null });
    await setzeFrist(srv.sql, { callId, art: "uebergabe", um: abgehobenAt });
  };
  try {
    await mitNeustart({ env: env2, vorbereiten: (srv) => incomingText(srv), bearbeiten }, async (srv) => {
      const { id } = await einzigerCall(srv, t);
      const callAnfragen = () => telnyx.anfragen.filter((anfrage) => anfrage.method === "POST" && anfrage.pfad === `/v2/texml/Accounts/acc_b8/Calls/${CALL_SID}`);
      await srv.warteBis(t, () => callAnfragen().length >= ZWEIMAL, [telnyx.ereignisse]);
      const [umleitung, auflegen] = callAnfragen();
      assert.deepEqual(umleitung.form, { Url: `${PUBLIC_URL}${elRueckfallUrl({ callId: id, quelle: EL_RUECKFALL_QUELLE.FRIST })}`, Method: "POST" });
      assert.deepEqual(auflegen.form, { Status: "completed" });
    });
  } finally {
    await telnyx.close();
  }
});
