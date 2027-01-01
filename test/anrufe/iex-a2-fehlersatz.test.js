import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import {
  EL_MIN_CONVERSATION_MS,
  EL_RUECKFALL_QUELLE,
  INBOUND_EL_GRUND,
  RUECKFALL_ENTSCHEIDUNG,
  ausgehendeRueckfallEntscheidungFuer,
  elFehlersatzDirektiven,
  elRueckfallUrl,
  rueckfallEntscheidungFuer,
  vermerkeUebergabeGescheitert,
  makeCallFinish,
  billThunk,
} from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { LOCALES, SUPPORTED_LANGUAGES, localeFor } from "../../src/i18n/locales.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { telnyxWebhookEvents } from "../../src/telephony/adapters/telnyx/webhook-events.js";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { DIRECTIVE, hangup, say } from "../../src/begriffe/directives.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { kundeAusZustand, storeOpsFacade } from "../helpers.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { CONV_ID, INBOUND_FROM, INBOUND_TO, isoVor, seedInboundElCall, seedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kundenkontextAusZustand } from "../gemeinsam/kundenkontext-aus-zustand.js";
import { OHNE_EL_ZUGANG } from "../config-namespaces-helper.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";

const EL_INBOUND = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
const OWNER_NAME = "Jonas";
const PUBLIC_URL = "https://agent.test";
const { inboundElLocaleOf } = elevenlabsOutbound();
const AGENT_STIMME = "v_agent";
const FAKE_NOW_MS = Date.parse("2026-09-15T10:00:00.000Z");
const SPAETER_MS = FAKE_NOW_MS + EL_MIN_CONVERSATION_MS;
const ALT_GEBUNDEN_S = 10;
const EINMAL = 1;
const HTTP_OK = 200;

const isoAt = (ms) => new Date(ms).toISOString();
const elCall = (extra = {}) => ({ status: "active", costProfile: EL_INBOUND, elFallbackAt: null, elevenlabsConversationId: null, elBoundAt: null, ...extra });
const gebundenerCall = (boundMs, extra = {}) => elCall({ elevenlabsConversationId: CONV_ID, elBoundAt: isoAt(boundMs), ...extra });
const budgetCall = (extra = {}) => ({ status: "active", costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET, ...extra });

const FEHLERSATZ_MIT_NAME = Object.freeze({
  de: "Hier ist der KI-Assistent von Jonas. Es ist ein technischer Fehler aufgetreten, bitte rufen Sie später noch einmal an.",
  en: "This is Jonas's AI assistant. A technical error has occurred, please call again later.",
  fr: "Ici l'assistant IA de Jonas. Une erreur technique est survenue, veuillez rappeler plus tard.",
});
const FEHLERSATZ_OHNE_NAME = Object.freeze({
  de: "Hier ist ein KI-Assistent. Es ist ein technischer Fehler aufgetreten, bitte rufen Sie später noch einmal an.",
  en: "This is an AI assistant. A technical error has occurred, please call again later.",
  fr: "Ici un assistant IA. Une erreur technique est survenue, veuillez rappeler plus tard.",
});
const KEIN_TEXT_NAME = 42;
const LEERE_NAMEN = Object.freeze(["", "   ", null, undefined, KEIN_TEXT_NAME]);

const KONSOLEN_KANAELE = Object.freeze(["log", "warn", "error"]);

async function mitKonsole(run) {
  const zeilen = { log: [], warn: [], error: [] };
  const original = Object.fromEntries(KONSOLEN_KANAELE.map((kanal) => [kanal, console[kanal]]));
  for (const kanal of KONSOLEN_KANAELE)
    console[kanal] = (...teile) => {
      zeilen[kanal].push(teile.map(String).join(" "));
    };
  try {
    await run(zeilen);
  } finally {
    Object.assign(console, original);
  }
}

test("IEX-A2-1: rueckfallEntscheidungFuer - Enum und Entscheidungstabelle E4", () => {
  assert.deepEqual({ ...RUECKFALL_ENTSCHEIDUNG }, { AUFLEGEN: "auflegen", FEHLERSATZ: "fehlersatz" });
  const { AUFLEGEN, FEHLERSATZ } = RUECKFALL_ENTSCHEIDUNG;
  const faelle = [
    ["kein Call", null, AUFLEGEN],
    ["beendet WARTET", elCall({ status: "completed" }), AUFLEGEN],
    ["beendet GEBUNDEN", gebundenerCall(FAKE_NOW_MS, { status: "completed" }), AUFLEGEN],
    ["Budget-Call", budgetCall(), AUFLEGEN],
    ["Call ohne Profil", { status: "active", costProfile: null }, AUFLEGEN],
    ["RUECKFALL", elCall({ elFallbackAt: isoAt(FAKE_NOW_MS) }), AUFLEGEN],
    ["GEBUNDEN seit 5 s", gebundenerCall(FAKE_NOW_MS - 5_000), AUFLEGEN],
    ["GEBUNDEN seit 4,999 s", gebundenerCall(FAKE_NOW_MS - 4_999), FEHLERSATZ],
    ["WARTET", elCall(), FEHLERSATZ],
    ["GEBUNDEN mit unlesbarem elBoundAt", elCall({ elevenlabsConversationId: CONV_ID, elBoundAt: "kaputt" }), FEHLERSATZ],
  ];
  for (const [name, call, erwartet] of faelle) assert.equal(rueckfallEntscheidungFuer({ call, nowMs: FAKE_NOW_MS }), erwartet, name);
});

test("IEX-A2-3: inboundFehlersatz - Wortlaut O3 je Sprache, getrimmter Name, O4-Form ohne Namen", () => {
  assert.deepEqual([...SUPPORTED_LANGUAGES].sort(), Object.keys(FEHLERSATZ_MIT_NAME).sort());
  for (const sprache of SUPPORTED_LANGUAGES) {
    const fehlersatz = LOCALES[sprache].inboundFehlersatz;
    assert.equal(fehlersatz(OWNER_NAME), FEHLERSATZ_MIT_NAME[sprache], sprache);
    assert.equal(fehlersatz(`  ${OWNER_NAME}  `), FEHLERSATZ_MIT_NAME[sprache], `${sprache} getrimmt`);
    for (const name of LEERE_NAMEN) assert.equal(fehlersatz(name), FEHLERSATZ_OHNE_NAME[sprache], `${sprache} ${JSON.stringify(name)}`);
  }
  assert.ok(LOCALES.de.inboundFehlersatz(OWNER_NAME).startsWith("Hier ist der KI-Assistent von Jonas."));
  assert.ok(LOCALES.en.inboundFehlersatz(OWNER_NAME).startsWith("This is Jonas's AI assistant."));
  assert.ok(LOCALES.fr.inboundFehlersatz(OWNER_NAME).startsWith("Ici l'assistant IA de Jonas."));
});

test("IEX-A2-4: elFehlersatzDirektiven - Say in Agentenstimme + Hangup, kein Gather, kein Dial", () => {
  for (const sprache of SUPPORTED_LANGUAGES) {
    const bundle = LOCALES[sprache];
    const text = bundle.inboundFehlersatz(OWNER_NAME);
    const direktiven = elFehlersatzDirektiven({ text, voiceProfile: bundle.voiceProfile, voiceId: AGENT_STIMME });
    assert.deepEqual(direktiven.map((direktive) => direktive.kind), [DIRECTIVE.SAY, DIRECTIVE.HANGUP], sprache);
    assert.equal(direktiven[0].voiceId, AGENT_STIMME);
    const xml = renderDirectives(direktiven);
    assert.equal(xml, renderDirectives([say(text, bundle.voiceProfile), hangup()]), sprache);
    assert.ok(xml.includes("<Hangup/>") && !xml.includes("<Gather") && !xml.includes("<Dial"), xml);
  }
  const [ohneStimme] = elFehlersatzDirektiven({ text: "x", voiceProfile: LOCALES.de.voiceProfile, voiceId: "" });
  assert.equal(Object.hasOwn(ohneStimme, "voiceId"), false);
});

test("IEX-A2-6: vermerkeUebergabeGescheitert - Marker, Grund, Fristen; set-once", () => {
  assert.deepEqual({ ...INBOUND_EL_GRUND }, { EL_UEBERGABE_GESCHEITERT: "el_uebergabe_gescheitert", EL_OHNE_REGISTRIERUNG: "ohne_el_registrierung" });
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = seedWartenderElCall(state, { answeredVorS: 1 });
  const geloescht = [];
  const deps = { store: baueRouteStore(state), inboundBridges: { clearDeadlines: (callId) => geloescht.push(callId) } };

  vermerkeUebergabeGescheitert({ callId: call.id, grund: INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT, nowMs: FAKE_NOW_MS }, deps);
  assert.equal(call.elFallbackAt, isoAt(FAKE_NOW_MS));
  assert.equal(call.failureReason, INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT);
  assert.deepEqual(geloescht, [call.id]);

  vermerkeUebergabeGescheitert({ callId: call.id, grund: INBOUND_EL_GRUND.EL_OHNE_REGISTRIERUNG, nowMs: SPAETER_MS }, deps);
  assert.equal(call.elFallbackAt, isoAt(FAKE_NOW_MS));
  assert.equal(call.failureReason, INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT);
});

function baueRouteState() {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  state.tenants[0].ownerName = OWNER_NAME;
  state.numbers.push({ id: "num_iex_a2", e164: INBOUND_TO, tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx", status: "active", providerNumberId: null, language: "de" });
  return state;
}

const mitSprache = (call) => Object.assign(call, { language: "de" });
const seedWartend = (state) => mitSprache(seedWartenderElCall(state, { answeredVorS: 1 }));
const seedGebunden = (state) => mitSprache(seedInboundElCall(state, { answeredVorS: 1 }));

function baueRouteStore(state, spione = neueSpione()) {
  const fassade = storeOpsFacade(state);
  return {
    ...fassade,
    markAnswered: (id) => ops.markAnswered(state, id),
    markInboundElFallback: (id, iso) => {
      spione.marker.push(id);
      return ops.markInboundElFallback(state, id, iso);
    },
    recordFailureReason: (id, grund) => {
      spione.gruende.push(grund);
      return fassade.recordFailureReason(id, grund);
    },
    tenantContext: (id) => kundenkontextAusZustand(state, id),
    kunde: async (id) => kundeAusZustand(state, id),
    kundeOderRueckfall: async (id) => kundeAusZustand(state, id),
    numberRecordByE164: async (e164) => state.numbers.find((nummer) => nummer.e164 === e164 && nummer.status === "active") ?? null,
    handyAnruferMerken: async () => false,
  };
}

const ROUTE_CONFIG = () => withConfigNamespaces({ skipTwilioSignatureCheck: true, publicUrl: PUBLIC_URL, telnyxElevenLabs: { voiceId: AGENT_STIMME } });

const nieErwartet = (name) => () => {
  throw new Error(`${name} darf auf diesem Weg nicht laufen`);
};

function baueRouter({ store, ersetzt = {} }) {
  return makeVoiceRoutes({
    store,
    config: ROUTE_CONFIG(),
    audit: () => {},
    voiceRender: { render: (direktiven) => renderDirectives(direktiven), turnDirectives: nieErwartet("turnDirectives"), sayInCallVoice: nieErwartet("sayInCallVoice"), followupTurnDirectives: nieErwartet("followupTurnDirectives") },
    directiveSynth: { synthesizeDirectiveAudio: async (_call, direktiven) => direktiven },
    ttsStore: { takeOnce: async () => null },
    lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: true }) },
    finishCall: nieErwartet("finishCall"),
    webhookEvents: () => telnyxWebhookEvents,
    providerFromHeaders: () => null,
    inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk,
    startInboundNachlauf: nieErwartet("startInboundNachlauf"),
    inboundBridges: { clearDeadlines: () => {} },
    ...ersetzt,
  });
}

function neueSpione() {
  return { marker: [], gruende: [] };
}

async function mitRoute(router, run) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(router);
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  const post = async (pfad, felder = {}, pruefeAntwort = () => {}) => {
    const res = await abrufMitFrist(`${basis}${pfad}`, { method: "POST", body: new URLSearchParams(felder) });
    assert.equal(res.status, HTTP_OK);
    pruefeAntwort(res);
    return res.text();
  };
  try {
    await run(post);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function pruefeAlsXmlGekennzeichnet(res) {
  const typ = res.headers.get("content-type") ?? "";
  assert.ok(typ.startsWith("text/xml"), `Telnyx erkennt die Ansage nur als text/xml, Content-Type war: "${typ}"`);
}

const postRueckfall = (post, { callId, quelle }) => post(elRueckfallUrl({ callId, quelle }), {}, pruefeAlsXmlGekennzeichnet);

function fehlersatzOhneAufloesungXml({ language, ownerName }) {
  const bundle = localeFor(language);
  return renderDirectives([say(bundle.inboundFehlersatz(ownerName), bundle.voiceProfile), hangup()]);
}

function pruefeVermerkt(call) {
  assert.ok(call.elFallbackAt, "Marker gesetzt");
  assert.equal(call.failureReason, INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT);
}

const stimmeHoerbar = (direktiven) => direktiven.map((direktive) => (direktive.voiceId ? { ...direktive, text: `[Stimme ${direktive.voiceId}] ${direktive.text}` } : direktive));

test("IEX-A2-7: kommt die Uebergabe an ElevenLabs nicht zustande, hoert der Anrufer den Fehlersatz in der Stimme des Agenten, der Anruf ist als gescheitert vermerkt, und das Protokoll nennt keine volle Nummer", async () => {
  const state = baueRouteState();
  const call = seedWartend(state);
  const store = baueRouteStore(state);
  const { voiceId } = inboundElLocaleOf({ store, config: ROUTE_CONFIG(), call });
  const ersetzt = { directiveSynth: { synthesizeDirectiveAudio: async (_call, direktiven) => stimmeHoerbar(direktiven) } };
  await mitKonsole(async (zeilen) => {
    await mitRoute(baueRouter({ store, ersetzt }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, renderDirectives([say(`[Stimme ${voiceId}] ${FEHLERSATZ_MIT_NAME.de}`, LOCALES.de.voiceProfile), hangup()]));
    });
    pruefeVermerkt(call);
    assert.equal(call.transcript.length, 0);
    for (const zeile of Object.values(zeilen).flat()) for (const nummer of [INBOUND_FROM, INBOUND_TO]) assert.ok(!zeile.includes(nummer), zeile);
  });
});

async function speicherMitNichtLesbaremKunden(t) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const speicher = makePgStoreMitSperre({ withClient: (fn) => fn(db) });
  await speicher.init();
  await db.query(`UPDATE tenant SET owner_name = $2, first_name = $2 WHERE id = $1`, [BOOTSTRAP_TENANT_ID, OWNER_NAME]);
  const stoerung = await stoereDatenbank(t, db.query, { tabelle: "tenant", bei: "lesen" });
  const { tenantContext, kunde, kundeOderRueckfall } = speicher;
  return { kundenlesung: { tenantContext, kunde, kundeOderRueckfall }, stoerung };
}

test("8323: ist die Kundenzeile nicht lesbar, antwortet der Rückfall trotzdem mit dem Fehlersatz ohne Namen", async (t) => {
  const { kundenlesung, stoerung } = await speicherMitNichtLesbaremKunden(t);
  const state = baueRouteState();
  const call = seedWartend(state);
  const store = { ...baueRouteStore(state), ...kundenlesung };
  const erwarteteStimme = inboundElLocaleOf({ store, config: ROUTE_CONFIG(), call }).voiceId;
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      const fehlersatz = { text: FEHLERSATZ_OHNE_NAME.de, voiceProfile: LOCALES.de.voiceProfile, voiceId: erwarteteStimme };
      assert.equal(text, renderDirectives(elFehlersatzDirektiven(fehlersatz)));
    });
    await stoerung.beheben();
    pruefeVermerkt(call);
  });
});

test("8323: ist die Kundenzeile nicht lesbar und scheitert die Synthese, spricht der Rueckfall trotzdem den Fehlersatz ohne Namen", async (t) => {
  const { kundenlesung, stoerung } = await speicherMitNichtLesbaremKunden(t);
  const state = baueRouteState();
  const call = seedWartend(state);
  const store = { ...baueRouteStore(state), ...kundenlesung };
  const ersetzt = { directiveSynth: { synthesizeDirectiveAudio: async () => Promise.reject(new Error("synthese kaputt")) } };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store, ersetzt }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: "de", ownerName: "" }));
    });
    await stoerung.beheben();
    pruefeVermerkt(call);
  });
});

test("IEX-A2-9a: scheitert die Synthese, hoert der Anrufer den Fehlersatz trotzdem, dann wird aufgelegt, und der Anruf ist als gescheitert vermerkt", async () => {
  const state = baueRouteState();
  const call = seedWartend(state);
  const ersetzt = { directiveSynth: { synthesizeDirectiveAudio: async () => Promise.reject(new Error("synthese kaputt")) } };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store: baueRouteStore(state), ersetzt }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: "de", ownerName: OWNER_NAME }));
    });
    pruefeVermerkt(call);
  });
});

test("IEX-A2-9b: reattachActiveCall wirft (unbekannter Call) -> O4-Form + Hangup, keine Store-Schreibung", async () => {
  const state = baueRouteState();
  const spione = neueSpione();
  const ersetzt = { lifecycle: { reattachActiveCall: async () => Promise.reject(new Error("reattach kaputt")) } };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store: baueRouteStore(state, spione), ersetzt }), async (post) => {
      const text = await postRueckfall(post, { callId: "call_unbekannt", quelle: EL_RUECKFALL_QUELLE.FRIST });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: undefined, ownerName: "" }));
    });
  });
  assert.deepEqual(spione.marker, []);
  assert.deepEqual(spione.gruende, []);
});

function renderErsterWurfWirft() {
  let aufrufe = 0;
  return (direktiven) => {
    aufrufe += EINMAL;
    if (aufrufe === EINMAL) throw new Error("render kaputt");
    return renderDirectives(direktiven);
  };
}

test("IEX-A2-9c: GEBUNDEN alt, erster render wirft -> kein Marker (Nachlauf bleibt), Fehlersatz + Hangup", async () => {
  const state = baueRouteState();
  const call = Object.assign(seedGebunden(state), { elBoundAt: isoVor(ALT_GEBUNDEN_S) });
  const spione = neueSpione();
  const voiceRender = { render: renderErsterWurfWirft(), turnDirectives: nieErwartet("turnDirectives"), sayInCallVoice: nieErwartet("sayInCallVoice"), followupTurnDirectives: nieErwartet("followupTurnDirectives") };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store: baueRouteStore(state, spione), ersetzt: { voiceRender } }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: "de", ownerName: OWNER_NAME }));
    });
  });
  assert.equal(call.elFallbackAt, null);
  assert.deepEqual(spione.marker, []);
});

test("IEX-A2-9d: laesst sich der gescheiterte Anruf nicht vermerken, hoert der Anrufer den Fehlersatz trotzdem, dann wird aufgelegt", async () => {
  const state = baueRouteState();
  const call = seedWartend(state);
  const store = { ...baueRouteStore(state), markInboundElFallback: nieErwartet("markInboundElFallback") };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: "de", ownerName: OWNER_NAME }));
    });
  });
});

function seedFehlersatzCall(state) {
  const call = seedWartend(state);
  ops.markInboundElFallback(state, call.id, isoAt(FAKE_NOW_MS));
  ops.recordFailureReason(state, call.id, INBOUND_EL_GRUND.EL_UEBERGABE_GESCHEITERT);
  ops.addTranscript(state, call.id, "agent", LOCALES.de.inboundNotice);
  ops.endCallRecord(state, call.id, "completed");
  return call;
}

function abschlussMit(state) {
  const gebucht = [];
  const benachrichtigt = [];
  const { finishCall } = makeCallFinish({
    store: {
      load: () => state,
      withStoreLock: (fn) => fn(),
      markBilled: async (id) => ops.markBilled(state, id),
      tenantContext: async (id) => kundenkontextAusZustand(state, id),
      addNotification: async (_titel, _text, { callId }) => benachrichtigt.push(callId),
      markInboxEntry: async () => {},
      purgeTranscript: async () => {},
    },
    config: { billing: { paymentEnabled: false, smsCostCents: 0 }, privacy: {} },
    metering: { recordVoiceMinuteMeter: (call) => gebucht.push(call.id), reconcileVoiceBudget: () => {} },
    messaging: () => {},
    summarizeCall: nieErwartet("summarizeCall"),
    audit: () => {},
    mailer: { sendMail: async (mail) => benachrichtigt.push(mail) },
  });
  return { finishCall, gebucht, benachrichtigt };
}

test("IEX-A2-10: ein Anruf, der mit dem Fehlersatz endete, wird einmal gebucht, und der Kunde bekommt keine Benachrichtigung", async () => {
  const state = baueRouteState();
  const call = seedFehlersatzCall(state);
  const { finishCall, gebucht, benachrichtigt } = abschlussMit(state);
  await mitKonsole(() => finishCall(call));
  assert.deepEqual({ gebucht, benachrichtigt }, { gebucht: [call.id], benachrichtigt: [] });
});

test("IEX-A2-11: ein gescheiterter Anruf ohne Uebergabe an ElevenLabs wird einmal gebucht, und der Kunde bekommt genau eine Benachrichtigung", async () => {
  const state = baueRouteState();
  const call = ops.createCall(state, { direction: "inbound", from: INBOUND_FROM, to: INBOUND_TO, tenantId: BOOTSTRAP_TENANT_ID, language: "de" });
  ops.recordCostProfile(state, call.id, KOSTENPROFIL.TELNYX_INBOUND_BUDGET);
  ops.endCallRecord(state, call.id, "failed");
  const { finishCall, gebucht, benachrichtigt } = abschlussMit(state);
  await mitKonsole(() => finishCall(call));
  assert.deepEqual({ gebucht, benachrichtigt }, { gebucht: [call.id], benachrichtigt: [call.id] });
});

for (const callStatus of ["completed", "failed"]) {
  test(`IEX-A2-12: meldet Telnyx ${callStatus} zweimal, bevor ElevenLabs uebernommen hat, wird der Anruf einmal gebucht, und der Kunde bekommt keine Benachrichtigung`, async () => {
    const state = baueRouteState();
    const call = seedWartend(state);
    const { finishCall, gebucht, benachrichtigt } = abschlussMit(state);
    await mitKonsole(() =>
      mitRoute(baueRouter({ store: baueRouteStore(state), ersetzt: { finishCall } }), async (post) => {
        await post(`/voice/status?callId=${call.id}`, { CallStatus: callStatus });
        await offeneArbeitAbwarten();
        await post(`/voice/status?callId=${call.id}`, { CallStatus: callStatus });
        await offeneArbeitAbwarten();
      }),
    );
    assert.deepEqual({ gebucht, benachrichtigt }, { gebucht: [call.id], benachrichtigt: [] });
    assert.ok(call.billedAt, "der Anruf ist als gebucht vermerkt");
  });
}

test("IEX-A2-9e: Synthese wirft bei englischem Anruf -> Fehlersatz ohne Aufloesung in der Sprache des Anrufs", async () => {
  const state = baueRouteState();
  const call = Object.assign(seedWartend(state), { language: "en" });
  const ersetzt = { directiveSynth: { synthesizeDirectiveAudio: async () => Promise.reject(new Error("synthese kaputt")) } };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store: baueRouteStore(state), ersetzt }), async (post) => {
      const text = await postRueckfall(post, { callId: call.id, quelle: EL_RUECKFALL_QUELLE.DIAL_ENDE });
      assert.equal(text, fehlersatzOhneAufloesungXml({ language: "en", ownerName: OWNER_NAME }));
      assert.notEqual(text, fehlersatzOhneAufloesungXml({ language: "de", ownerName: OWNER_NAME }));
    });
  });
});

test("IEX-A2-9f: /voice/incoming scheitert nach dem Anlegen bei deutschem Anruf -> technischer Abbruchsatz in der Sprache des Anrufs", async () => {
  const state = baueRouteState();
  const fassade = baueRouteStore(state);
  const kundeNichtLesbar = async () => {
    throw new Error("kunde nicht lesbar");
  };
  const store = {
    ...fassade,
    tenantPrivateNumber: () => null,
    beanspruecheEingehend: async ({ felder }) => ops.createCall(state, { ...felder, language: "de" }),
    kundeOderRueckfall: kundeNichtLesbar,
    tenantContext: kundeNichtLesbar,
  };
  const ohneElZugang = withConfigNamespaces({ skipTwilioSignatureCheck: true, publicUrl: PUBLIC_URL, ...OHNE_EL_ZUGANG });
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store, ersetzt: { config: ohneElZugang, lifecycle: { armMaxDurationTimer: () => {} } } }), async (post) => {
      const text = await post("/voice/incoming", { CallSid: "CAiex9f", From: INBOUND_FROM, To: INBOUND_TO });
      const abbruch = (language) => renderDirectives([say(localeFor(language).turnErrorSpeech, localeFor(language).voiceProfile), hangup()]);
      assert.equal(text, abbruch("de"));
      assert.notEqual(text, abbruch("en"));
    });
  });
  assert.equal(state.calls.length, EINMAL, "der Anruf war beim Scheitern schon angelegt");
});

test("6579: ausgehend gilt nur ein laufender ungebundener Anruf im Rueckfall als gescheitert", () => {
  const ungebunden = (status) => ({ status, costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, answeredAt: isoAt(FAKE_NOW_MS) });
  const faelle = [
    [ungebunden("active"), "auflegen_gescheitert"],
    [ungebunden("completed"), "auflegen"],
    [ungebunden("cancelled"), "auflegen"],
    [null, "auflegen"],
  ];
  for (const [call, erwartet] of faelle) {
    assert.equal(ausgehendeRueckfallEntscheidungFuer({ call, nowMs: SPAETER_MS }), erwartet, String(call?.status));
  }
});

test("6759: ein Eingang ohne Zugang zu ElevenLabs ist als gescheitert vermerkt, mit dem Grund ohne_el_registrierung", async () => {
  const state = baueRouteState();
  const store = {
    ...baueRouteStore(state),
    tenantPrivateNumber: () => null,
    beanspruecheEingehend: async ({ felder }) => ops.createCall(state, felder),
    recordCostProfile: async (callId, profil) => ops.recordCostProfile(state, callId, profil),
  };
  const ersetzt = { config: withConfigNamespaces({ skipTwilioSignatureCheck: true, publicUrl: PUBLIC_URL, ...OHNE_EL_ZUGANG }), lifecycle: { armMaxDurationTimer: () => {} } };
  await mitKonsole(async () => {
    await mitRoute(baueRouter({ store, ersetzt }), async (post) => {
      await post("/voice/incoming", { CallSid: "CA6759abgewiesen", From: INBOUND_FROM, To: INBOUND_TO });
    });
  });
  assert.equal(state.calls.length, 1);
  const [abgewiesen] = state.calls;
  assert.equal(abgewiesen.failureReason, "ohne_el_registrierung");
  assert.ok(abgewiesen.elFallbackAt, "der Anruf traegt den Zeitpunkt des Scheiterns");
});
