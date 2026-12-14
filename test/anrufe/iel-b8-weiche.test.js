import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { starteAnbieterServer } from ".././gemeinsam/anbieter-attrappe.mjs";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import {
  EL_BINDING_AFTER_ANSWER_MS,
  EL_BRIDGE_START_DEADLINE_MS,
  EL_RUECKFALL_QUELLE,
  elRueckfallUrl,
} from "../../src/elevenlabs/inbound-bridges.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import {
  EL_DIAL_RING_TIMEOUT_S,
  EL_MIN_CONVERSATION_MS,
  RUECKFALL_ENTSCHEIDUNG,
  elUebergabeDirektiven,
} from "../../src/elevenlabs/inbound-rueckfall.ts";
import { INBOUND_EL_GRUND } from "../../src/elevenlabs/inbound-uebergabe-gescheitert.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { makeVoiceRoutes } from "../../src/routes/voice.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { MAX_CALL_DURATION_CAP_S } from "../../src/begriffe/anrufe.ts";
import { telnyxWebhookEvents } from "../../src/telephony/adapters/telnyx/webhook-events.js";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { DIRECTIVE, hangup, say } from "../../src/telephony/directives.ts";
import { INBOUND_PATH, logInboundPath } from "../../src/telephony/inbound-path.ts";
import { billThunk, terminateAndBillCall } from "../../src/telephony/call-termination.ts";
import { elBeinAnchors, elRueckfallAnchors } from "../../src/telephony/webhook-idempotenz.ts";
import { MS_PER_SECOND } from "../../src/utils/timer.ts";
import { withConfigNamespaces } from ".././config-namespaces-helper.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from ".././fixtures/elevenlabs-conversations.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  captureConsole,
  makeTelnyxSigner,
  normalizeIncomingTexml,
  nowSeconds,
  postTelnyxIncoming,
  quelltexteUnter,
  seedCall,
  seedWithTelnyxNumber,
  storeOpsFacade,
} from ".././helpers.js";
import { CONV_ID, INBOUND_FROM, INBOUND_TO, isoVor, seedInboundElCall, seedWartenderElCall, starteAnbieterAttrappe } from ".././_iel-inbound-harness.js";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";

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
const JUNG_VORSPRUNG_MS = 60_000;
const SCHNELLER_POLL_MS = 100;
const RUHE_NACH_BOOT_MS = 600;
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

test("IEL-B8-6: timeLimitS folgt maxDurationS des Calls, ohne Wert der absoluten Obergrenze", () => {
  assert.equal(uebergabe()[0].timeLimitS, TEST_MAX_DAUER_S);
  assert.equal(uebergabe({ call: uebergabeCall({ maxDurationS: null }) })[0].timeLimitS, MAX_CALL_DURATION_CAP_S);
});

test("IEL-B8-7: Klingelfrist und innere Frist enden vor der aeusseren Frist", () => {
  assert.ok(EL_DIAL_RING_TIMEOUT_S * MS_PER_SECOND < EL_BRIDGE_START_DEADLINE_MS);
  assert.ok(EL_BINDING_AFTER_ANSWER_MS < EL_BRIDGE_START_DEADLINE_MS);
});

test("IEL-B8-8: INBOUND_PATH.ELEVENLABS und seine eine Sonden-Zeile", async () => {
  assert.equal(INBOUND_PATH.ELEVENLABS, "elevenlabs");
  const zeilen = await captureConsole(() => logInboundPath({ callId: "c", path: INBOUND_PATH.ELEVENLABS }));
  assert.deepEqual(zeilen, ['[inbound-path] inbound_path {"callId":"c","path":"elevenlabs"}']);
});

test("IEL-B8-9: der SIP-Zugang hat in src/routes/voice.ts und im Inbound-Trunk-Schreiber je genau EINE Lesestelle, sonst nur config und Praedikat", () => {
  const vorkommen = quelltexteUnter("src")
    .map(([datei, inhalt]) => [datei, inhalt.split("sipPassword").length - EINMAL])
    .filter(([, anzahl]) => anzahl > 0);
  const dateien = Object.fromEntries(vorkommen);
  assert.deepEqual(Object.keys(dateien).sort(), [
    "src/config.ts",
    "src/elevenlabs/inbound-path-decision.ts",
    "src/elevenlabs/inbound-trunk-beleg.ts",
    "src/elevenlabs/nummern-registrierung.ts",
    "src/routes/voice.ts",
  ]);
  assert.equal(dateien["src/routes/voice.ts"], EINMAL);
  assert.equal(dateien["src/elevenlabs/nummern-registrierung.ts"], EINMAL);
  assert.equal(dateien["src/elevenlabs/inbound-trunk-beleg.ts"], EINMAL);
});

test("IEX-A3-10: first_message hat genau einen Schreiber je Richtung - Inbound-Builder und Outbound-Anrufstart", () => {
  const schreiber = quelltexteUnter("src")
    .map(([datei, inhalt]) => [datei, inhalt.split("first_message:").length - EINMAL])
    .filter(([, anzahl]) => anzahl > 0);
  assert.deepEqual(Object.fromEntries(schreiber), { "src/anrufe/start/anrufstart.ts": EINMAL });
});

test("IEL-B8-10: Idempotenz-Anker der zwei Routen - callId plus Unterscheider, sonst nichts", () => {
  const req = (query, body = {}) => ({ query, headers: {}, body });
  assert.deepEqual(elRueckfallAnchors(req({ callId: "c", quelle: "frist" })), ["rk:c:frist"]);
  assert.deepEqual(elRueckfallAnchors(req({ quelle: "frist" })), []);
  assert.deepEqual(elRueckfallAnchors(req({ callId: "c", quelle: ["dial_ende"] })), ["rk:c:"]);
  assert.deepEqual(elBeinAnchors(req({ callId: "c" }, { CallStatus: "answered" })), ["eb:c:answered"]);
  assert.deepEqual(elBeinAnchors(req({}, { CallStatus: "answered" })), []);
  assert.deepEqual(elBeinAnchors(req({ callId: "c" }, { CallStatus: ["answered"] })), ["eb:c:"]);
});

function baueBeinRouter({ state, armiert }) {
  return makeVoiceRoutes({
    store: storeOpsFacade(state),
    config: withConfigNamespaces({ skipTwilioSignatureCheck: true }),
    audit: () => {},
    voiceRender: { render: () => "", turnDirectives: () => [], sayInCallVoice: () => null, followupTurnDirectives: () => [] },
    directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
    ttsStore: { takeOnce: async () => null },
    lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: true }) },
    finishCall: async () => {},
    webhookEvents: () => telnyxWebhookEvents,
    providerFromHeaders: () => null,
    inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
    terminateAndBillCall,
    billThunk,
    startInboundNachlauf: () => {},
    inboundBridges: { armBindingDeadline: (callId) => armiert.push(callId) },
  });
}

async function mitBeinRoute(state, run) {
  const armiert = [];
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(baueBeinRouter({ state, armiert }));
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const postBein = async (callId, status) => {
    const res = await abrufMitFrist(`${url}/voice/el-bein?callId=${callId}`, { method: "POST", body: new URLSearchParams({ CallStatus: status }) });
    return { status: res.status, text: await res.text() };
  };
  try {
    await run({ postBein, armiert });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function seedBeinCalls(state) {
  const beendet = seedWartenderElCall(state, { answeredVorS: 1 });
  ops.endCallRecord(state, beendet.id, "completed");
  return {
    answered: seedWartenderElCall(state, { answeredVorS: 1 }),
    inProgress: seedWartenderElCall(state, { answeredVorS: 1 }),
    abgeschlossen: seedWartenderElCall(state, { answeredVorS: 1 }),
    gebunden: seedInboundElCall(state, { answeredVorS: 1 }),
    beendet,
  };
}

test("IEL-B8-11: /voice/el-bein - nur answered/in-progress eines aktiven WARTENDEN Beins armiert die innere Frist, genau einmal", async () => {
  const state = ops.makeDefaultState();
  const calls = seedBeinCalls(state);
  const zeilen = await captureConsole(() =>
    mitBeinRoute(state, async ({ postBein, armiert }) => {
      const antworten = [
        await postBein(calls.answered.id, "answered"),
        await postBein(calls.answered.id, "answered"),
        await postBein(calls.inProgress.id, "in-progress"),
        await postBein(calls.abgeschlossen.id, "completed"),
        await postBein(calls.gebunden.id, "answered"),
        await postBein(calls.beendet.id, "answered"),
        await postBein("call_unbekannt", "answered"),
      ];
      for (const antwort of antworten) assert.equal(antwort.status, HTTP_OK);
      assert.deepEqual(armiert, [calls.answered.id, calls.inProgress.id]);
    }),
  );
  const beinZeilen = zeilen.filter((zeile) => zeile.startsWith("[el-bein]"));
  assert.ok(beinZeilen.some((zeile) => zeile.includes(`"callId":"${calls.answered.id}"`) && zeile.includes('"angenommen":true')));
  for (const zeile of beinZeilen) for (const nummer of [INBOUND_FROM, INBOUND_TO]) assert.ok(!zeile.includes(nummer), zeile);
});

const ANRUFZEILEN_SQL = `SELECT c.id, c.stream_token, c.max_duration_s, c.cost_profile, c.el_fallback_at, c.failure_reason,
    c.billed_at, c.summary, c.inbox_entry_at, c.elevenlabs_conversation_id,
    (SELECT count(*)::int FROM transcript_segment t WHERE t.call_id = c.id) AS transkript_zeilen
  FROM call c ORDER BY c.seq`;
const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";
const KOSTENDECKE_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, hard_cap_cents = EXCLUDED.hard_cap_cents
  RETURNING tenant_id`;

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
const zeilenMit = (srv, marke) => srv.stdout.split(marke).length - EINMAL;
const bindungsTokenAus = (texml) => texml.match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))[1];

async function deutscheNummerNachsaeen(srv) {
  const { rows } = await srv.sql(NUMMERNSPRACHE_SQL, [TELNYX_TEST_TENANT_NUMBER, "de"]);
  if (rows.length !== EINMAL) throw new Error(`Testaufbau: Nummer ${TELNYX_TEST_TENANT_NUMBER} fehlt, Sprache de nicht gesetzt`);
}

async function kostendeckenNachsaeen(srv, tenantBudgets) {
  for (const { tenantId, budgetCents, hardCapCents } of tenantBudgets) {
    const { rows } = await srv.sql(KOSTENDECKE_SQL, [tenantId, budgetCents, hardCapCents]);
    if (rows.length !== EINMAL) throw new Error(`Testaufbau: Kostendecke fuer ${tenantId} nicht gesetzt`);
  }
}

async function starteMitDeutscherNummer({ env, seed }) {
  const { tenantBudgets = [], ...bestand } = seed;
  const srv = await starteHermesAufPglite({ env, seed: bestand });
  try {
    await deutscheNummerNachsaeen(srv);
    await kostendeckenNachsaeen(srv, tenantBudgets);
    return await srv.neustart();
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
}

async function mitServer({ env = {}, seed }, run) {
  const srv = seed === undefined ? await starteHermesAufPglite({ env }) : await starteMitDeutscherNummer({ env, seed });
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

test("IEL-B8-12: Schalter an + gepinnt - Dial/Sip als erstes Verb, Redirect dial_ende; Sonde, Profil, kein Transkript, kein Passwort im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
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

    await srv.warteBis(t, () => /"path":"elevenlabs"/.test(srv.stdout));
    assert.equal(zeilenMit(srv, '"path":"elevenlabs"'), EINMAL);
    assert.equal(zeilenMit(srv, '"path":"budget"'), 0);
    assert.ok(!srv.stdout.includes(SIP_PASSWORD), "das SIP-Passwort steht nie im Log");
    assert.equal(call.costProfile, EL_INBOUND);
    assert.equal(call.transkriptZeilen, 0);
    assert.equal(call.elFallbackAt, null);
  });
});

const BUDGET_CENTS = 100;

function erschoepfterSeed() {
  const state = ops.makeDefaultState();
  state.tenants[0].ownerName = OWNER_NAME;
  state.numbers.push({ id: "num_telnyx", e164: TELNYX_TEST_TENANT_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx", status: "active", providerNumberId: null });
  ops.setTenantBudget(state, BOOTSTRAP_TENANT_ID, { budgetCents: BUDGET_CENTS, hardCapCents: BUDGET_CENTS });
  ops.addVoiceUsageCostCents(state, BOOTSTRAP_TENANT_ID, BUDGET_CENTS, new Date().toISOString());
  const { costMicroCentsRem, ...verbrauchInCent } = state.usage[BOOTSTRAP_TENANT_ID];
  if (costMicroCentsRem !== 0) throw new Error("Testaufbau: der Mikrocent-Rest muss 0 sein, er hat in Postgres keine Spalte");
  state.usage[BOOTSTRAP_TENANT_ID] = verbrauchInCent;
  return state;
}

test("IEL-B8-14: die Sicherungen vor der Weiche greifen auch mit Schalter an - Kostendecke und unbekannte Nummer", async (ctx) => {
  await mitServer({ env: EL_AN_ENV, seed: erschoepfterSeed() }, async (srv) => {
    await ctx.test("IEL-B8-14a: Tenant-Decke erschoepft -> Ansage + Hangup, kein Dial, kein Call", async () => {
      const texml = await incomingText(srv);
      assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `englische Ansage bei erreichter Kostendecke: ${texml}`);
      assert.ok(texml.includes("<Hangup/>"));
      assert.ok(!texml.includes("<Dial"));
      assert.equal(zeilenMit(srv, '"path":"elevenlabs"'), 0);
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

test("IEL-B8-15: beide Routen liegen hinter der Ed25519-Signaturpruefung - unsigniert 403, signiert 200", { timeout: ZEITGRENZE_MS }, async (t) => {
  const signer = makeTelnyxSigner();
  const env = { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 };
  await mitServer({ env }, async (srv) => {
    for (const pfad of ["/voice/el-rueckfall?callId=x&quelle=frist", "/voice/el-bein?callId=x"]) {
      const res = await postVoice(srv, { pfad, body: { CallStatus: "answered" } });
      assert.equal(res.status, HTTP_FORBIDDEN, pfad);
    }
    await srv.warteBis(t, () => /\[voice-signature\] .*path=\/voice\/el-rueckfall/.test(srv.stdout));
    await srv.warteBis(t, () => /\[voice-signature\] .*path=\/voice\/el-bein/.test(srv.stdout));

    const rueckfall = signierterUmschlag(signer, { CallSid: CALL_SID });
    const signiertRueckfall = await abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=x&quelle=frist`, { method: "POST", ...rueckfall });
    assert.equal(signiertRueckfall.status, HTTP_OK);
    assert.equal(await signiertRueckfall.text(), HANGUP_XML);
    const bein = signierterUmschlag(signer, { CallStatus: "answered" });
    const signiertBein = await abrufMitFrist(`${srv.localUrl}/voice/el-bein?callId=x`, { method: "POST", ...bein });
    assert.equal(signiertBein.status, HTTP_OK);
  });
});

const MATRIX_IDS = Object.freeze({
  wartetDialEnde: "call_b8_a",
  wartetFrist: "call_b8_b",
  wartetOhneQuelle: "call_b8_c",
  wartetBogus: "call_b8_c2",
  jungFrist: "call_b8_d",
  jungDialEnde: "call_b8_e",
  altDialEnde: "call_b8_f",
  budget: "call_b8_i",
  beendet: "call_b8_j",
});

function matrixCall(id, extra = {}) {
  const jetzt = new Date().toISOString();
  return seedCall({ id, direction: "inbound", provider: "telnyx", from: INBOUND_FROM, to: TELNYX_TEST_TENANT_NUMBER, language: "de", answeredAt: jetzt, startedAt: jetzt, maxDurationS: TEST_MAX_DAUER_S, costProfile: EL_INBOUND, ...extra });
}

function matrixSeed() {
  const jung = { elevenlabsConversationId: CONV_ID, elBoundAt: new Date(Date.now() + JUNG_VORSPRUNG_MS).toISOString() };
  const ids = MATRIX_IDS;
  return {
    ...seedWithTelnyxNumber(),
    calls: [
      matrixCall(ids.wartetDialEnde),
      matrixCall(ids.wartetFrist),
      matrixCall(ids.wartetOhneQuelle),
      matrixCall(ids.wartetBogus),
      matrixCall(ids.jungFrist, jung),
      matrixCall(ids.jungDialEnde, jung),
      matrixCall(ids.altDialEnde, { elevenlabsConversationId: CONV_ID, elBoundAt: isoVor(ALT_GEBUNDEN_S) }),
      matrixCall(ids.budget, { costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET }),
      matrixCall(ids.beendet, { status: "completed" }),
    ],
  };
}

const storeCall = async (srv, id) => (await anrufZeilen(srv)).find((call) => call.id === id);

const EL_RUECKFALL_LOG_JSON = "[el-rueckfall] {";
const rueckfallLogEintrag = (zeile) => JSON.parse(zeile.slice(EL_RUECKFALL_LOG_JSON.length - EINMAL));
function rueckfallLogEintraege(srv) {
  const zeilen = srv.stdout.split("\n");
  return zeilen.filter((zeile) => zeile.startsWith(EL_RUECKFALL_LOG_JSON)).map(rueckfallLogEintrag);
}

async function rueckfallMitLog(srv, t, { callId, quelle, entscheidung, logCallId = callId }) {
  const text = await postRueckfall(srv, { callId, quelle });
  const logQuelle = Object.values(EL_RUECKFALL_QUELLE).includes(quelle) ? quelle : "unbekannt";
  const passt = (eintrag) => eintrag.callId === logCallId && eintrag.quelle === logQuelle && eintrag.entscheidung === entscheidung;
  await srv.warteBis(t, () => rueckfallLogEintraege(srv).some(passt));
  const eintrag = rueckfallLogEintraege(srv).findLast(passt);
  return { text, msSeitBindung: eintrag.ms_seit_bindung };
}

const fehlersatzTexml = () => renderDirectives([say(LOCALES.de.inboundFehlersatz(OWNER_NAME), LOCALES.de.voiceProfile), hangup()]);

async function pruefeFehlersatz(srv, t, { callId, quelle }) {
  const zeilenVorher = (await storeCall(srv, callId)).transkriptZeilen;
  const ergebnis = await rueckfallMitLog(srv, t, { callId, quelle, entscheidung: RUECKFALL_ENTSCHEIDUNG.FEHLERSATZ });
  assert.equal(ergebnis.text, fehlersatzTexml());
  const anrufe = await anrufeSobald(srv, t, (zeilen) => Boolean(zeilen.find((zeile) => zeile.id === callId)?.elFallbackAt));
  const call = anrufe.find((zeile) => zeile.id === callId);
  assert.equal(call.failureReason, INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT);
  assert.equal(call.transkriptZeilen, zeilenVorher);
  return ergebnis;
}

const istJungGebunden = (ms) => typeof ms === "number" && ms < EL_MIN_CONVERSATION_MS;


test("IEL-B8-16: /voice/el-rueckfall - Entscheidungsmatrix am echten Server (Fehlersatz)", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  const attrappe = await starteAnbieterAttrappe();
  const env = { ELEVENLABS_API_BASE: attrappe.url, ELEVENLABS_API_KEY: "test-key" };
  const ids = MATRIX_IDS;
  try {
    await mitServer({ env, seed: matrixSeed() }, async (srv) => {
      const erste = {};
      await ctx.test("IEL-B8-16a: WARTET + dial_ende -> Fehlersatz + Hangup, Marker, Grund, keine Transkriptzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
        const { text, msSeitBindung } = await pruefeFehlersatz(srv, t, { callId: ids.wartetDialEnde, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
        assert.equal(msSeitBindung, null);
        erste.text = text;
      });
      await ctx.test("IEL-B8-16b: WARTET + frist -> Fehlersatz", { timeout: ZEITGRENZE_MS }, async (t) => {
        await pruefeFehlersatz(srv, t, { callId: ids.wartetFrist, quelle: EL_RUECKFALL_QUELLE.FRIST });
      });
      await ctx.test("IEL-B8-16c: WARTET ohne quelle bzw. mit quelle=bogus -> Fehlersatz", { timeout: ZEITGRENZE_MS }, async (t) => {
        await pruefeFehlersatz(srv, t, { callId: ids.wartetOhneQuelle, quelle: undefined });
        await pruefeFehlersatz(srv, t, { callId: ids.wartetBogus, quelle: "bogus" });
      });
      await ctx.test("IEL-B8-16d: GEBUNDEN jung + frist -> Fehlersatz, Marker", { timeout: ZEITGRENZE_MS }, async (t) => {
        const { msSeitBindung } = await pruefeFehlersatz(srv, t, { callId: ids.jungFrist, quelle: EL_RUECKFALL_QUELLE.FRIST });
        assert.ok(istJungGebunden(msSeitBindung), String(msSeitBindung));
      });
      await ctx.test("IEL-B8-16e: GEBUNDEN jung + dial_ende -> Fehlersatz, Marker", { timeout: ZEITGRENZE_MS }, async (t) => {
        const { msSeitBindung } = await pruefeFehlersatz(srv, t, { callId: ids.jungDialEnde, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
        assert.ok(istJungGebunden(msSeitBindung), String(msSeitBindung));
      });
      await ctx.test("IEL-B8-16f: GEBUNDEN alt + dial_ende -> genau Hangup, kein Marker", { timeout: ZEITGRENZE_MS }, async (t) => {
        const { text } = await rueckfallMitLog(srv, t, { callId: ids.altDialEnde, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE, entscheidung: RUECKFALL_ENTSCHEIDUNG.AUFLEGEN });
        assert.equal(text, HANGUP_XML);
        assert.equal((await callsOf(srv)).find((call) => call.id === ids.altDialEnde).elFallbackAt, null);
      });
      await ctx.test("IEL-B8-16g: laufender Rueckfall erneut mit frist -> genau Hangup, keine Transkriptzeile", { timeout: ZEITGRENZE_MS }, async (t) => {
        const zeilenVorher = (await storeCall(srv, ids.wartetDialEnde)).transkriptZeilen;
        const { text } = await rueckfallMitLog(srv, t, { callId: ids.wartetDialEnde, quelle: EL_RUECKFALL_QUELLE.FRIST, entscheidung: RUECKFALL_ENTSCHEIDUNG.AUFLEGEN });
        assert.equal(text, HANGUP_XML);
        assert.equal((await callsOf(srv)).find((call) => call.id === ids.wartetDialEnde).transcript.length, zeilenVorher);
      });
      await ctx.test("IEL-B8-16h: identische Wiederholung von (a) -> byte-identische Antwort", async () => {
        assert.equal(await postRueckfall(srv, { callId: ids.wartetDialEnde, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE }), erste.text);
      });
      await ctx.test("IEL-B8-16j: beendeter Call -> Hangup", { timeout: ZEITGRENZE_MS }, async (t) => {
        const { text } = await rueckfallMitLog(srv, t, { callId: ids.beendet, quelle: EL_RUECKFALL_QUELLE.FRIST, entscheidung: RUECKFALL_ENTSCHEIDUNG.AUFLEGEN, logCallId: null });
        assert.equal(text, HANGUP_XML);
      });
    });
  } finally {
    await attrappe.close();
  }
});

async function anrufSpaltenSetzen(srv, t, spalten) {
  const { id } = await einzigerCall(srv, t);
  const namen = Object.keys(spalten);
  const zuweisungen = namen.map((name, index) => `${name} = $${index + 2}`).join(", ");
  const { rows } = await srv.sql(`UPDATE call SET ${zuweisungen} WHERE id = $1 RETURNING id`, [id, ...Object.values(spalten)]);
  if (rows.length !== EINMAL) throw new Error(`Testaufbau: Anruf ${id} nicht bearbeitet`);
}

async function mitNeustart({ env, vorbereiten, bearbeiten = async () => {} }, run) {
  let srv = await starteHermesAufPglite({ env, seed: seedWithTelnyxNumber() });
  try {
    await deutscheNummerNachsaeen(srv);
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
    assert.equal(zeilenMit(srv, "[inbound-path]"), 0);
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

function systemTextDer(anfrage) {
  const { system } = JSON.parse(anfrage);
  return typeof system === "string" ? system : system.map((block) => block.text).join("");
}

test("IEL-B8-19: Ende-zu-Ende - Uebergabe, Bindung, Carrier-Ende, Nachlauf, Zusammenfassung ueber die Anbieter-Zeilen auf Englisch, ohne serverseitige Hinweis-Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitAttrappen({ modellText: MODELL_ZUSAMMENFASSUNG, conversation: CONVERSATION_DONE_WITH_ANALYSIS }, async ({ env, modell }) => {
    await mitServer({ env, seed: seedWithTelnyxNumber() }, async (srv) => {
      await bindeUeberInit(srv);
      await srv.warteBis(t, () => /\[el-init\] gebunden/.test(srv.stdout));
      assert.equal(zeilenMit(srv, "[el-init] gebunden"), EINMAL);
      const { id } = await einzigerCall(srv, t);
      await postStatus(srv, id);
      const fertig = ([eintrag]) => Boolean(eintrag.billedAt && eintrag.summary && eintrag.inboxEntryAt);
      await anrufeSobald(srv, t, fertig);
      const [call] = await callsOf(srv);

      const anbieterZeilen = CONVERSATION_DONE_WITH_ANALYSIS.transcript;
      const zusammenfassungsAnfrage = modell.bodies.find((body) => body.includes(anbieterZeilen[0].message));
      assert.ok(zusammenfassungsAnfrage, "die Zusammenfassung sieht die erste Anbieter-Zeile");
      for (const zeile of anbieterZeilen) assert.ok(zusammenfassungsAnfrage.includes(zeile.message), zeile.message);
      assert.ok(!zusammenfassungsAnfrage.includes(HINWEIS_TEILSTRING), "keine serverseitige Hinweis-Zeile");
      const systemText = systemTextDer(zusammenfassungsAnfrage);
      assert.ok(
        systemText.startsWith(LOCALES[EINGANGSSPRACHE].summarySystem(OWNER_NAME)),
        `die Zusammenfassung eines eingehenden Anrufs wird mit der englischen Vorgabe angefordert: ${systemText}`,
      );
      assert.ok(
        systemText.includes(`the BCP-47 code "${EINGANGSSPRACHE}"`),
        `die Zusammenfassung eines eingehenden Anrufs wird in ${EINGANGSSPRACHE} angefordert: ${systemText}`,
      );
      assert.equal(call.summary, "B8 ok");
      assert.ok(call.inboxEntryAt);
      assert.equal(zeilenMit(srv, "[el-inbound] nachlauf gestartet"), EINMAL);

      await postStatus(srv, id);
      await srv.warteBis(t, () => zeilenMit(srv, "[voice/status]") >= ZWEIMAL);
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
      await new Promise((resolve) => setTimeout(resolve, RUHE_NACH_BOOT_MS));
      assert.equal(attrappe.gets().length, 0, "der Boot re-armiert fuer einen Rueckfall keinen Ergebnisabruf");

      assert.equal(await postRueckfall(srv, { callId: id, quelle: EL_RUECKFALL_QUELLE.FRIST }), HANGUP_XML);

      await postStatus(srv, id);
      await anrufeSobald(srv, t, ([call]) => Boolean(call.billedAt));
      const { calls, notifications } = await srv.leseSpeicher();
      assert.equal(attrappe.gets().length, 0);
      assert.equal(modell.bodies.length, 0, "keine Zusammenfassung fuer eine gescheiterte Uebergabe");
      assert.equal(notifications.length, 0, "keine Notification fuer eine gescheiterte Uebergabe");
      await postStatus(srv, id);
      await srv.warteBis(t, () => zeilenMit(srv, "[voice/status]") >= ZWEIMAL);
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
  const bearbeiten = (srv) => anrufSpaltenSetzen(srv, t, { answered_at: abgehobenAt, frist_uebergabe_at: abgehobenAt, instanz: null });
  try {
    await mitNeustart({ env: env2, vorbereiten: (srv) => incomingText(srv), bearbeiten }, async (srv) => {
      const { id } = await einzigerCall(srv, t);
      const callAnfragen = () => telnyx.anfragen.filter((anfrage) => anfrage.pfad === `/v2/texml/Accounts/acc_b8/Calls/${CALL_SID}`);
      await srv.warteBis(t, () => callAnfragen().length >= ZWEIMAL, [telnyx.ereignisse]);
      const [umleitung, auflegen] = callAnfragen();
      assert.deepEqual(umleitung.form, { Url: `${PUBLIC_URL}${elRueckfallUrl({ callId: id, quelle: EL_RUECKFALL_QUELLE.FRIST })}`, Method: "POST" });
      assert.deepEqual(auflegen.form, { Status: "completed" });
      await srv.warteBis(t, () => /\[el-inbound\] umleitung_fehlgeschlagen/.test(srv.stdout));
    });
  } finally {
    await telnyx.close();
  }
});

const EL_REGISTRIERT_ENV = Object.freeze({ ...EL_AN_ENV });
const ABGEWIESEN_SONDE = '"path":"abgewiesen"';

test("IEX-A9-13: registrierte_dids, Tenant-Decke erschoepft - die Kostendecke greift VOR der Abweisung", async () => {
  await mitServer({ env: EL_REGISTRIERT_ENV, seed: erschoepfterSeed() }, async (srv) => {
    const texml = await incomingText(srv);
    assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `englische Ansage bei erreichter Kostendecke: ${texml}`);
    assert.ok(!texml.includes(LOCALES.en.inboundFehlersatz(OWNER_NAME)));
    assert.equal((await callsOf(srv)).length, 0);
    assert.equal(zeilenMit(srv, ABGEWIESEN_SONDE), 0);
  });
});

import crypto from "node:crypto";
import { statusAnchors, vorspannAnchors } from "../../src/telephony/webhook-idempotenz.ts";

const umschlagAnker = (zeitstempel, rohkoerper) => `e:${crypto.createHash("sha256").update(`${zeitstempel}|${rohkoerper}`).digest("hex")}`;

test("IEL-B8-30: Umschlag-Anker ohne Anruf-Kennung ist e: plus SHA-256 aus Zeitstempel und Rohkörper, mit Kennung kommt sie davor", () => {
  const kopf = { "telnyx-timestamp": "1700000000" };
  const req = { headers: kopf, rawBody: "roh-koerper", query: {} };
  const mitKennung = crypto.createHash("sha256").update("1700000000|c1|roh-koerper").digest("hex");
  assert.deepEqual(statusAnchors({ ...req, query: { callId: "c1" } }), [`se:${mitKennung}`]);
  assert.deepEqual(vorspannAnchors({ ...req, query: { callId: "c1" } }), [`ve:${mitKennung}`]);
  assert.deepEqual(statusAnchors({ ...req, query: {} }), [`s${umschlagAnker("1700000000", "roh-koerper")}`]);
  assert.deepEqual(vorspannAnchors({ headers: {}, rawBody: "x", query: {} }), []);
});

const ZEITSTEMPEL_KOPF = { "telnyx-timestamp": "1700000000" };

test("IEL-B8-31: Ereignis-Anker tragen Praefix, Anruf-Kennung und Unterscheider genau; ohne query und body werfen sie nicht", () => {
  assert.deepEqual(elRueckfallAnchors({ headers: {} }), []);
  assert.deepEqual(elRueckfallAnchors({ headers: {}, query: { callId: "c1", quelle: "q" } }), ["rk:c1:q"]);
  assert.deepEqual(elBeinAnchors({ headers: {}, query: { callId: "c1" } }), ["eb:c1:"]);
  assert.deepEqual(elBeinAnchors({ headers: {}, query: { callId: "c1" }, body: { CallStatus: "completed" } }), ["eb:c1:completed"]);
  const roh = { headers: ZEITSTEMPEL_KOPF, rawBody: "roh-koerper" };
  assert.deepEqual(statusAnchors(roh), [`s${umschlagAnker("1700000000", "roh-koerper")}`]);
  assert.deepEqual(vorspannAnchors(roh), [`v${umschlagAnker("1700000000", "roh-koerper")}`]);
});
