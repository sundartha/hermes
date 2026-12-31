import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import {
  EL_CALL_BINDING_SIP_HEADER,
  INITIATION_RESPONSE_TYPE,
  buildInitiationResponse,
  callBindingTokenOf,
  elevenlabsOutbound,
  sipHeadersFormOf,
} from "../../src/elevenlabs/registry.ts";
import { INIT_WEBHOOK_TOKEN_MIN_LENGTH } from "../../src/begriffe/inbound-path-decision.ts";
import { hasInboundNotice } from "../../src/i18n/eingang.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import {
  ELEVENLABS_INIT_PATH,
  INIT_TOKEN_HEADER,
} from "../../src/begriffe/anrufe.ts";
import {
  EL_INIT_WIEDERHOLUNG_FRIST_MS,
  INIT_ANTWORT,
  makeElevenLabsInitWebhookRoutes,
} from "../../src/anrufe/routen/webhooks-elevenlabs-init.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { templatePlaceholderNames } from ".././helpers/el-vorlage-variablen.mjs";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  storeOpsFacade,
} from ".././helpers.js";
import { starteHermesAufTestdatenbank } from ".././pg-helpers.js";
import {
  INBOUND_FROM,
  INBOUND_TO,
  TRAEGER_SID,
  elInboundInitSpawnEnv,
  initBindungsKoerper,
  seedWartenderElCall,
  spawnSeedWartenderElCall,
} from ".././_iel-inbound-harness.js";
import { abrufMitFrist } from ".././gemeinsam/antwortfrist.mjs";
import { kundenkontextAusZustand } from "../gemeinsam/kundenkontext-aus-zustand.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const FELD_JE_SCHLUESSEL = { streamToken: "streamToken", konversation: "elevenlabsConversationId" };
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

const INIT_TOKEN = "i".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const ZU_KURZES_TOKEN = "i".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH - 1);
const AGENT_ID = "agent_iel_b6";
const WERKZEUG_GEHEIMNIS = "iel-b6-init-werkzeug-geheim";
const OWNER_NAME = "Jonas Beispiel";
const PLATZHALTER_NAME = "Jonas {{x}}";
const NAMENS_TEIL = "Jonas";
const CONV_A = "conv_b6_a";
const CONV_B = "conv_b6_b";
const KEINE_KOPFZEILEN_FORM = Number.MAX_SAFE_INTEGER;
const FALSCHES_BINDUNGS_TOKEN = "0123456789abcdef0123456789abcdef";
const FAKE_START_MS = Date.parse("2026-09-15T10:00:00.000Z");
const FRISCH_BEANTWORTET_S = 2;
const GATE_UNAVAILABLE = "unavailable";
const VORLAGE_DE = LOCALES.de;
const { inboundElLocaleOf } = elevenlabsOutbound();

function baueConfig({
  enabled = true,
  tenantIds = [BOOTSTRAP_TENANT_ID],
  initWebhookToken = INIT_TOKEN,
  agentId = AGENT_ID,
  werkzeugGeheimnis = "",
} = {}) {
  return {
    voice: {
      elevenLabsToolToken: werkzeugGeheimnis,
      elevenLabsInbound: {
        enabled,
        tenantIds,
        sipUser: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER,
        sipPassword: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD,
        initWebhookToken,
      },
      elevenLabsOutbound: { agentId },
    },
    telnyx: { telnyxElevenLabs: { voiceId: "" } },
  };
}

function baueInitStore(state) {
  return {
    ...storeOpsFacade(state),
    aktiveAnrufeMitSchluessel: async (schluessel, wert) =>
      state.calls.filter((call) => call.status === "active" && call[FELD_JE_SCHLUESSEL[schluessel]] === wert),
    attachActiveCall: async (id) => state.calls.find((call) => call.id === id && call.status === "active") ?? null,
    bindInboundElConversation: (id, bindung) => ops.bindInboundElConversation(state, id, bindung),
    tenantContext: (id) => kundenkontextAusZustand(state, id),
  };
}

function baueZustand({ ownerName = OWNER_NAME } = {}) {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  state.tenants[0].ownerName = ownerName;
  state.numbers.push({
    id: "num_b6",
    e164: INBOUND_TO,
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  const call = seedWartenderElCall(state, { answeredVorS: FRISCH_BEANTWORTET_S });
  call.language = VORLAGE_DE.language;
  return { state, call };
}

async function mitInitRoute({ state, config = baueConfig(), storeUeberschreibung = {} }, run) {
  const uhr = { nowMs: FAKE_START_MS };
  const stelleUhr = (nowMs) => Object.assign(uhr, { nowMs });
  const geloescht = [];
  const store = { ...baueInitStore(state), ...storeUeberschreibung };
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsInitWebhookRoutes({
      store,
      config,
      bridges: { clearDeadlines: (callId) => geloescht.push(callId) },
      now: () => uhr.nowMs,
    }),
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}${ELEVENLABS_INIT_PATH}`;
  try {
    return await run({ url, stelleUhr, geloescht, store, config });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const initBody = ({ bindung, conversationId = CONV_A, agentId = AGENT_ID, extra = {} }) => ({
  ...initBindungsKoerper({ bindung, agentId, conversationId }),
  ...extra,
});

async function initAnfrage(url, { token = INIT_TOKEN, body }) {
  const headers = { "content-type": "application/json" };
  if (token !== null) headers[INIT_TOKEN_HEADER] = token;
  const res = await abrufMitFrist(url, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}

async function einzelFall({ config = baueConfig(), body = null, zustand = baueZustand(), storeUeberschreibung = {} } = {}) {
  return mitInitRoute({ state: zustand.state, config, storeUeberschreibung }, async (route) => {
    const antwort = await initAnfrage(route.url, { body: body ?? initBody({ bindung: zustand.call.streamToken }) });
    return { ...antwort, ...zustand, ...route };
  });
}

test("IEL-B6-1: Init-Token fehlt, leer oder falsch -> 403 mit konstantem Koerper, Store unveraendert", async () => {
  const { state, call } = baueZustand();
  const vorher = JSON.stringify(state);
  await mitInitRoute({ state }, async ({ url }) => {
    for (const token of [null, "", "x".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH)]) {
      const antwort = await initAnfrage(url, { token, body: initBody({ bindung: call.streamToken }) });
      assert.equal(antwort.status, HTTP_FORBIDDEN, `token=${JSON.stringify(token)}`);
      assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.VERWEIGERT));
    }
  });
  assert.equal(JSON.stringify(state), vorher);
});

test("IEL-B6-2: ein konfiguriertes Token unter der Mindestlaenge oder leer gilt als leer -> 403 fuer jeden Aufruf", async () => {
  for (const initWebhookToken of [ZU_KURZES_TOKEN, ""]) {
    const { state, call } = baueZustand();
    await mitInitRoute({ state, config: baueConfig({ initWebhookToken }) }, async ({ url }) => {
      const antwort = await initAnfrage(url, { token: initWebhookToken, body: initBody({ bindung: call.streamToken }) });
      assert.equal(antwort.status, HTTP_FORBIDDEN, `konfiguriert laenge=${initWebhookToken.length}`);
    });
    assert.equal(call.elevenlabsConversationId, null);
  }
});

function baueRbZustand() {
  const zustand = baueZustand();
  const { state } = zustand;
  const budget = ops.createCall(state, { direction: "inbound", from: INBOUND_FROM, to: INBOUND_TO, twilioSid: TRAEGER_SID, tenantId: BOOTSTRAP_TENANT_ID });
  ops.recordCostProfile(state, budget.id, KOSTENPROFIL.TELNYX_INBOUND_BUDGET);
  const rueckfall = seedWartenderElCall(state, { answeredVorS: FRISCH_BEANTWORTET_S });
  ops.markInboundElFallback(state, rueckfall.id, new Date().toISOString());
  const beendet = seedWartenderElCall(state, { answeredVorS: FRISCH_BEANTWORTET_S });
  ops.endCallRecord(state, beendet.id, "completed");
  const fremdGebunden = seedWartenderElCall(state, { answeredVorS: FRISCH_BEANTWORTET_S });
  ops.bindInboundElConversation(state, fremdGebunden.id, { conversationId: CONV_B, nowIso: new Date(FAKE_START_MS).toISOString() });
  return { ...zustand, budget, rueckfall, beendet, fremdGebunden };
}

test("IEL-B6-3: jede Ablehnung der Zuordnung ist 404 mit byte-gleichem Koerper ohne Daten, keine Bindung", async () => {
  const zustand = baueRbZustand();
  const { state } = zustand;
  const konversationenVorher = state.calls.map((eintrag) => eintrag.elevenlabsConversationId);
  const faelle = {
    fehlt: initBody({ bindung: undefined }),
    leer: initBody({ bindung: "" }),
    falsch: initBody({ bindung: FALSCHES_BINDUNGS_TOKEN }),
    budget: initBody({ bindung: zustand.budget.streamToken }),
    rueckfall: initBody({ bindung: zustand.rueckfall.streamToken }),
    nichtAktiv: initBody({ bindung: zustand.beendet.streamToken }),
    gebundenAndereId: initBody({ bindung: zustand.fremdGebunden.streamToken }),
    ohneKopfzeilen: { ...initBody({ bindung: undefined }), sip_headers: undefined },
  };
  await mitInitRoute({ state }, async ({ url }) => {
    for (const [name, body] of Object.entries(faelle)) {
      const antwort = await initAnfrage(url, { body });
      assert.equal(antwort.status, HTTP_NOT_FOUND, name);
      assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF), name);
      for (const verboten of ["dynamic_variables", "owner_name", OWNER_NAME, BOOTSTRAP_TENANT_ID])
        assert.ok(!antwort.text.includes(verboten), `${name}: ${verboten} im Koerper`);
    }
  });
  assert.deepEqual(state.calls.map((eintrag) => eintrag.elevenlabsConversationId), konversationenVorher);
});

test("IEL-B6-4: fremde oder unkonfigurierte agent_id und abweichende called_number -> 404", async () => {
  const fremd = baueZustand();
  const fremdeAgentId = await einzelFall({ zustand: fremd, body: initBody({ bindung: fremd.call.streamToken, agentId: "agent_fremd" }) });
  assert.equal(fremdeAgentId.status, HTTP_NOT_FOUND);
  assert.equal((await einzelFall({ config: baueConfig({ agentId: "" }) })).status, HTTP_NOT_FOUND);
  const abweichend = baueZustand();
  const andereNummer = await einzelFall({
    zustand: abweichend,
    body: initBody({ bindung: abweichend.call.streamToken, extra: { called_number: "+491709999999" } }),
  });
  assert.equal(andereNummer.status, HTTP_NOT_FOUND);
  assert.equal(abweichend.call.elevenlabsConversationId, null);
});

test("IEL-B6-4b: called_number fehlt oder ist nur anders geschrieben -> 200", async () => {
  const ohne = baueZustand();
  const ohneNummer = await einzelFall({ zustand: ohne, body: initBody({ bindung: ohne.call.streamToken, extra: { called_number: undefined } }) });
  assert.equal(ohneNummer.status, HTTP_OK);
  const formatiert = baueZustand();
  const mitTrennern = await einzelFall({
    zustand: formatiert,
    body: initBody({ bindung: formatiert.call.streamToken, extra: { called_number: "+49 170-000 0000" } }),
  });
  assert.equal(mitTrennern.status, HTTP_OK);
});

test("IEL-B6-5: Tenant ohne Listeneintrag -> 200 und Bindung", async () => {
  const ergebnis = await einzelFall({ config: baueConfig({ tenantIds: [] }) });
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.call.elevenlabsConversationId, CONV_A);
});

test("IEL-B6-6a: Treffer -> 200, jeder Platzhalter der Vorlage kommt mit, Inbound-Leerwerte, keine Rueckfrage", async () => {
  const ergebnis = await einzelFall();
  assert.equal(ergebnis.status, HTTP_OK);
  const antwort = JSON.parse(ergebnis.text);
  const variablen = antwort.dynamic_variables;
  assert.equal(antwort.type, INITIATION_RESPONSE_TYPE);
  const fehlend = [...templatePlaceholderNames()].filter((name) => !Object.hasOwn(variablen, name));
  assert.deepEqual(fehlend, [], "ein Platzhalter der Vorlage fehlt, der Anbieter bricht das Gespraech vor dem ersten Wort ab");
  for (const leer of ["voicemail_line", "callee", "objective", "opening_line", "eroeffnung", "call_limit_s"])
    assert.equal(variablen[leer], "", leer);
  assert.equal(variablen.consult_available, GATE_UNAVAILABLE);
  assert.ok(variablen.inbound_situation.includes(OWNER_NAME));
  assert.ok(!variablen.inbound_situation.includes("{{"));
});

test("IEL-B6-6e: der eingehende Anruf bekommt den Mandanten-Nachweis seines Kontos mit, ohne Werkzeug-Geheimnis bleibt er leer", async () => {
  const erwartet = mandantenTokenFuer({ geheimnis: WERKZEUG_GEHEIMNIS, mandant: BOOTSTRAP_TENANT_ID });
  for (const [werkzeugGeheimnis, nachweis] of [[WERKZEUG_GEHEIMNIS, erwartet], ["", ""]]) {
    const ergebnis = await einzelFall({ config: baueConfig({ werkzeugGeheimnis }) });
    assert.equal(ergebnis.status, HTTP_OK);
    assert.equal(JSON.parse(ergebnis.text).dynamic_variables.tenant_token, nachweis);
  }
});

async function lageVon(zustand) {
  const ergebnis = await einzelFall({ zustand });
  assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
  const { situation, task, may_agree: mayAgree, open_points: openPoints } = JSON.parse(ergebnis.text).dynamic_variables;
  return { situation, task, mayAgree, openPoints };
}

const TEXTE = LOCALES.en.prompt.gespraechslage;
const EROEFFNUNG_MIT_KI_HINWEIS =
  "Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?";

test("Ein Fremder ruft an: Der Agent erfährt, für wen er abnimmt, darf nichts zusagen und verspricht nur, es auszurichten", async () => {
  assert.deepEqual(await lageVon(baueZustand()), {
    situation: TEXTE.eingehend({ owner: "Jonas Beispiel" }),
    task: TEXTE.aufgabeEingehend,
    mayAgree: TEXTE.keineZusage,
    openPoints: `${TEXTE.rueckfrageUnmoeglich({ owner: "Jonas Beispiel" })} ${TEXTE.nurNachschlagen({ nachschlagen: "unavailable" })}`,
  });
});

test("Der Auftraggeber ruft von seiner eigenen Nummer an: Der Agent spricht ihn direkt an und kennt den KI-Hinweis für jeden anderen am Apparat", async () => {
  const zustand = baueZustand();
  zustand.call.callerIsOwner = true;
  const lage = await lageVon(zustand);
  assert.deepEqual(lage, {
    situation: TEXTE.eingehendVomAuftraggeber({ owner: "Jonas Beispiel", pflichtsatz: EROEFFNUNG_MIT_KI_HINWEIS }),
    task: TEXTE.aufgabeEingehend,
    mayAgree: TEXTE.keineZusage,
    openPoints: TEXTE.nurNachschlagen({ nachschlagen: "unavailable" }),
  });
  assert.ok(lage.situation.includes(EROEFFNUNG_MIT_KI_HINWEIS), `"${EROEFFNUNG_MIT_KI_HINWEIS}" fehlt in situation: ${lage.situation}`);
});

test("IEL-B6-6b: Treffer -> first_message = inboundEroeffnung(ownerName) der aufgeloesten Sprache, Sprache und Stimme aus inboundElLocaleOf", async () => {
  const ergebnis = await einzelFall();
  const override = JSON.parse(ergebnis.text).conversation_config_override;
  const locale = inboundElLocaleOf({ store: ergebnis.store, config: ergebnis.config, call: ergebnis.call });
  assert.equal(override.agent.first_message, VORLAGE_DE.inboundEroeffnung(OWNER_NAME));
  assert.equal(override.agent.language, locale.language);
  assert.equal(locale.language, VORLAGE_DE.language);
  assert.equal(override.tts.voice_id, locale.voiceId);
  assert.equal(hasInboundNotice(override.agent.first_message), true);
});

test("IEL-B6-6c: Treffer -> Bindung am Datensatz mit der Uhr der Route, Fristen genau einmal geloescht", async () => {
  const ergebnis = await einzelFall();
  assert.equal(ergebnis.call.elevenlabsConversationId, CONV_A);
  assert.equal(ergebnis.call.elBoundAt, new Date(FAKE_START_MS).toISOString());
  assert.deepEqual(ergebnis.geloescht, [ergebnis.call.id]);
});

test("IEL-B6-7: Hermes spricht am Telefon auf Deutsch und auf Englisch mit derselben Stimme", async () => {
  const deutsch = await einzelFall();
  const englischZustand = baueZustand();
  englischZustand.call.language = "en";
  const englisch = await einzelFall({ zustand: englischZustand });
  const overrideDe = JSON.parse(deutsch.text).conversation_config_override;
  const overrideEn = JSON.parse(englisch.text).conversation_config_override;
  assert.equal(overrideDe.agent.language, "de");
  assert.equal(overrideEn.agent.language, "en");
  assert.ok(overrideDe.tts.voice_id, "der deutsche Anruf nennt eine Stimme");
  assert.equal(overrideEn.tts.voice_id, overrideDe.tts.voice_id);
});

async function mitGebundenemCall(run) {
  const { state, call } = baueZustand();
  await mitInitRoute({ state }, async (route) => {
    const body = initBody({ bindung: call.streamToken });
    const erste = await initAnfrage(route.url, { body });
    assert.equal(erste.status, HTTP_OK);
    await run({ ...route, state, call, body, erste });
  });
}

test("IEL-B6-9a: Wiederholung knapp vor Fristende -> dieselbe Antwort, keine neue Bindung, Fristen unberuehrt", async () => {
  await mitGebundenemCall(async ({ url, stelleUhr, geloescht, call, body, erste }) => {
    const gebundenUm = call.elBoundAt;
    stelleUhr(FAKE_START_MS + EL_INIT_WIEDERHOLUNG_FRIST_MS - 1);
    const zweite = await initAnfrage(url, { body });
    assert.equal(zweite.status, HTTP_OK);
    assert.deepEqual(JSON.parse(zweite.text), JSON.parse(erste.text));
    assert.equal(geloescht.length, 1);
    assert.equal(call.elBoundAt, gebundenUm);
  });
});

test("IEL-B6-9b: Wiederholung ab Fristende -> 404 ohne Daten", async () => {
  await mitGebundenemCall(async ({ url, stelleUhr, body }) => {
    stelleUhr(FAKE_START_MS + EL_INIT_WIEDERHOLUNG_FRIST_MS);
    const spaet = await initAnfrage(url, { body });
    assert.equal(spaet.status, HTTP_NOT_FOUND);
    assert.equal(spaet.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF));
  });
});

test("IEL-B6-9c: gleiches Token mit anderer conversation_id innerhalb der Frist -> 404, Bindung unveraendert", async () => {
  await mitGebundenemCall(async ({ url, call }) => {
    const andere = await initAnfrage(url, { body: initBody({ bindung: call.streamToken, conversationId: CONV_B }) });
    assert.equal(andere.status, HTTP_NOT_FOUND);
    assert.equal(call.elevenlabsConversationId, CONV_A);
  });
});

test("IEL-B6-9d: anderes Token mit gleicher conversation_id innerhalb der Frist -> 404", async () => {
  await mitGebundenemCall(async ({ url }) => {
    const fremd = await initAnfrage(url, { body: initBody({ bindung: FALSCHES_BINDUNGS_TOKEN }) });
    assert.equal(fremd.status, HTTP_NOT_FOUND);
  });
});

test("IEL-B6-11: das Protokoll nennt nie Token, Bindungskennung, Konversation oder Namen und uebernimmt keinen fremden Zeilenumbruch", async (t) => {
  const { state, call } = baueZustand();
  const zeilen = [];
  for (const ausgabe of ["log", "warn", "error"]) t.mock.method(console, ausgabe, (...teile) => zeilen.push(teile.map(String).join(" ")));
  await mitInitRoute({ state }, async ({ url }) => {
    await initAnfrage(url, { token: null, body: initBody({ bindung: call.streamToken }) });
    await initAnfrage(url, { body: { ...initBody({ bindung: FALSCHES_BINDUNGS_TOKEN }), "boeser\nschluessel": 1 } });
    await initAnfrage(url, { body: initBody({ bindung: call.streamToken }) });
  });
  const log = zeilen.join("\n");
  for (const geheim of [INIT_TOKEN, call.streamToken, CONV_A, OWNER_NAME, "boeser\nschluessel"])
    assert.ok(!log.includes(geheim), `${JSON.stringify(geheim)} steht im Protokoll: ${log}`);
});

test("IEL-B6-12: Builder wirft nach der Bindung -> 500 ohne Daten (Restrisiko: Call bleibt GEBUNDEN)", async () => {
  const zustand = baueZustand();
  const zeitzoneErstImBuilderDefekt = async (id) =>
    Object.defineProperty({ ...(await kundenkontextAusZustand(zustand.state, id)) }, "timezone", {
      get() {
        throw new Error("zeitzone nicht lesbar");
      },
    });
  const ergebnis = await einzelFall({ zustand, storeUeberschreibung: { tenantContext: zeitzoneErstImBuilderDefekt } });
  assert.equal(ergebnis.status, HTTP_SERVER_ERROR);
  assert.equal(ergebnis.text, JSON.stringify(INIT_ANTWORT.INTERN));
  assert.ok(!ergebnis.text.includes("dynamic_variables"));
  assert.equal(ergebnis.call.elevenlabsConversationId, CONV_A);
});

test("IEL-B6-13b: callBindingTokenOf und sipHeadersFormOf ueber alle Formen", () => {
  const token = FALSCHES_BINDUNGS_TOKEN;
  const faelle = [
    { body: { sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token } }, form: "objekt", erwartet: token },
    { body: { sip_headers: [{ name: EL_CALL_BINDING_SIP_HEADER.toUpperCase(), value: token }] }, form: "liste", erwartet: token },
    { body: { sip_headers: { [EL_CALL_BINDING_SIP_HEADER.toLowerCase()]: token } }, form: "objekt", erwartet: token },
    { body: { dynamic_variables: { sip_hermes_call_binding: token } }, form: "fehlt", erwartet: token },
    { body: {}, form: "fehlt", erwartet: "" },
    { body: { sip_headers: KEINE_KOPFZEILEN_FORM }, form: "unbekannt", erwartet: "" },
    { body: { sip_headers: null }, form: "fehlt", erwartet: "" },
  ];
  for (const fall of faelle) {
    assert.equal(sipHeadersFormOf(fall.body), fall.form, JSON.stringify(fall.body));
    assert.equal(callBindingTokenOf(fall.body), fall.erwartet, JSON.stringify(fall.body));
  }
});

test("IEL-B6-13c: Kopfzeilen mit Nicht-Eintraegen, fremder Zeile zuerst, fehlendem oder falschem Wert und ohne Koerper (#6174)", () => {
  const token = FALSCHES_BINDUNGS_TOKEN;
  const name = EL_CALL_BINDING_SIP_HEADER;
  const andere = { name: "x-anderer", value: "fremder-wert" };
  const variablen = { sip_hermes_call_binding: token };
  const faelle = [
    { body: null, erwartet: "" },
    { body: undefined, erwartet: "" },
    { body: { sip_headers: [null, 3, [], { name: 5, value: "x" }, andere, { name, value: token, extra: 1 }] }, erwartet: token },
    { body: { sip_headers: [andere] }, erwartet: "" },
    { body: { sip_headers: [{ name }], dynamic_variables: variablen }, erwartet: token },
    { body: { sip_headers: [{ name, value: 5 }] }, erwartet: "" },
    { body: { sip_headers: { "x-anderer": "fremder-wert", [name]: token } }, erwartet: token },
    { body: { sip_headers: { [name]: 5 } }, erwartet: "" },
    { body: { sip_headers: { "x-anderer": "fremder-wert" }, dynamic_variables: variablen }, erwartet: token },
  ];
  for (const fall of faelle) assert.equal(callBindingTokenOf(fall.body), fall.erwartet, JSON.stringify(fall.body));
});

const agentDerAntwort = (ergebnis) => JSON.parse(ergebnis.text).conversation_config_override.agent;

test("IEX-A3-5: Eroeffnung mit Platzhalter -> 404 ohne Bindung, die Fristen laufen weiter, das Protokoll nennt den Namen nicht", async (t) => {
  const zeilen = [];
  for (const ausgabe of ["log", "warn", "error"]) t.mock.method(console, ausgabe, (...teile) => zeilen.push(teile.map(String).join(" ")));
  const ergebnis = await einzelFall({ zustand: baueZustand({ ownerName: PLATZHALTER_NAME }) });
  assert.equal(ergebnis.status, HTTP_NOT_FOUND);
  assert.equal(ergebnis.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF));
  assert.equal(ergebnis.call.elevenlabsConversationId, null);
  assert.deepEqual(ergebnis.geloescht, []);
  assert.ok(!zeilen.join("\n").includes(NAMENS_TEIL), zeilen.join("\n"));
});

test("IEX-A3-7: ein Name mit Platzhalter ergibt keine Antwort an ElevenLabs, und der Fehler nennt den Namen nicht", async () => {
  const { state, call } = baueZustand({ ownerName: PLATZHALTER_NAME });
  await assert.rejects(
    async () => buildInitiationResponse({ kunde: await baueInitStore(state).tenantContext(call.tenantId), config: baueConfig(), call, jetzt: () => new Date() }),
    (err) => !err.message.includes(NAMENS_TEIL),
  );
});

test("IEX-A3-8: ein Anruf mit unbekannter Sprache wird auf Englisch eroeffnet", async () => {
  const unbekannt = baueZustand();
  unbekannt.call.language = "xx";
  const agent = agentDerAntwort(await einzelFall({ zustand: unbekannt }));
  assert.equal(agent.language, "en");
  assert.equal(agent.first_message, "Hello, this is Jonas Beispiel's AI assistant. This call is transcribed and summarised. How can I help?");
});

test("IEX-A3-8c: hat der Auftraggeber keinen Namen hinterlegt, stellt sich die KI ohne Namen vor", async () => {
  const agent = agentDerAntwort(await einzelFall({ zustand: baueZustand({ ownerName: "" }) }));
  assert.equal(agent.first_message, "Hallo, hier ist ein KI-Assistent. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?");
});

test("IEX-A3-8b: callerIsOwner=true -> Owner-Eroeffnung als first_message; ohne das Feld die Fremd-Fassung", async () => {
  const owner = baueZustand();
  owner.call.callerIsOwner = true;
  const mitOwner = agentDerAntwort(await einzelFall({ zustand: owner }));
  assert.equal(mitOwner.first_message, VORLAGE_DE.inboundEroeffnungOwner("Jonas"));

  const fremd = agentDerAntwort(await einzelFall({ zustand: baueZustand() }));
  assert.equal(fremd.first_message, VORLAGE_DE.inboundEroeffnung(OWNER_NAME));
});

const SPAWN_CALL_ID = "call_iel_b6_init";
const SPAWN_BINDUNGS_TOKEN = "fedcba9876543210fedcba9876543210";

test("IEL-B6-14: am echten Server ist die Route gemountet - ohne Init-Token 403, mit Bindungs-Token 200 und gebunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: elInboundInitSpawnEnv(AGENT_ID),
    seed: spawnSeedWartenderElCall({
      callId: SPAWN_CALL_ID,
      bindungsToken: SPAWN_BINDUNGS_TOKEN,
      answeredVorS: FRISCH_BEANTWORTET_S,
    }),
  });
  try {
    const url = `${srv.localUrl}${ELEVENLABS_INIT_PATH}`;
    const body = initBody({ bindung: SPAWN_BINDUNGS_TOKEN });
    const ohneToken = await initAnfrage(url, { token: null, body });
    assert.equal(ohneToken.status, HTTP_FORBIDDEN);
    const mitToken = await initAnfrage(url, { token: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN, body });
    assert.equal(mitToken.status, HTTP_OK, mitToken.text);
    const stand = await srv.warteBis(t, async () => {
      const zustand = await srv.leseSpeicher();
      return zustand.calls.some((eintrag) => eintrag.id === SPAWN_CALL_ID && eintrag.elevenlabsConversationId === CONV_A) && zustand;
    });
    assert.ok(stand);
  } finally {
    await srv.stop();
  }
});

test("IEL-3479-5a: agent_id und conversation_id als Zahl, Liste, Objekt oder null -> 404, keine Bindung; gueltig -> 200", async () => {
  const nichtText = [42, ["x"], { a: 1 }, null];
  for (const feld of ["agentId", "conversationId"]) {
    for (const wert of nichtText) {
      const zustand = baueZustand();
      const antwort = await einzelFall({
        zustand,
        body: initBody({ bindung: zustand.call.streamToken, [feld]: wert }),
      });
      assert.equal(antwort.status, HTTP_NOT_FOUND, `${feld}=${JSON.stringify(wert)}`);
      assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF));
      assert.equal(zustand.call.elevenlabsConversationId, null, `${feld}=${JSON.stringify(wert)}`);
    }
  }
  const gueltig = baueZustand();
  const ok = await einzelFall({ zustand: gueltig, body: initBody({ bindung: gueltig.call.streamToken }) });
  assert.equal(ok.status, HTTP_OK);
  assert.equal(gueltig.call.elevenlabsConversationId, CONV_A);
});

test("IEL-3479-5b: Koerper als Liste -> 404 ohne Daten, keine Bindung", async () => {
  const zustand = baueZustand();
  await mitInitRoute({ state: zustand.state }, async ({ url }) => {
    for (const body of [[], [initBody({ bindung: zustand.call.streamToken })]]) {
      const antwort = await initAnfrage(url, { body });
      assert.equal(antwort.status, HTTP_NOT_FOUND, JSON.stringify(body));
      assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF));
    }
  });
  assert.equal(zustand.call.elevenlabsConversationId, null);
});

test("IEL-B6-12b: faellt der Speicher vor der Bindung aus -> 500, und der Anruf ist nicht gebunden", async () => {
  const ergebnis = await einzelFall({
    storeUeberschreibung: {
      tenantContext: async () => {
        throw new Error("speicher nicht erreichbar");
      },
    },
  });
  assert.equal(ergebnis.status, HTTP_SERVER_ERROR);
  assert.equal(ergebnis.text, JSON.stringify(INIT_ANTWORT.INTERN));
  assert.equal(ergebnis.call.elevenlabsConversationId, null);
});

test("IEL-B6-4c: leere called_number bei eingehendem Anruf gilt als fehlend -> 200", async () => {
  const zustand = baueZustand();
  const leer = await einzelFall({ zustand, body: initBody({ bindung: zustand.call.streamToken, extra: { called_number: "" } }) });
  assert.equal(leer.status, HTTP_OK);
});

test("IEL-B6-6d: der Agent bekommt als heutiges Datum das Datum am Ort des Auftraggebers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 23, 30) });
  const ergebnis = await einzelFall();
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(JSON.parse(ergebnis.text).dynamic_variables.today, "Friday, 2 January 2026");
});
