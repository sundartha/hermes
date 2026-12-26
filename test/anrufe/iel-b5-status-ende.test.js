import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { voiceMinutesOf } from "../../src/billing/eingang.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { telnyxWebhookEvents } from "../../src/telephony/adapters/telnyx/webhook-events.js";
import { makeCallLifecycle, billThunk, elevenLabsHangUpAction, hangUpAction, reattachActiveCall as reattachActiveCallCore } from "../../src/anrufe/eingang.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { MS_PER_SECOND } from "../../src/utils/timer.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import {
  callAttrappenBesitztJedenAnruf,
  seedCall,
  seedState,
  voiceAttrappenOhneSignatur,
} from "../helpers.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import {
  CONV_ID,
  INBOUND_FROM,
  INBOUND_TO,
  RUHE_TAKTE,
  TRAEGER_SID,
  baueHarness,
  isoVor,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  ruhe,
  seedInboundElCall,
  starteAnbieterAttrappe,
} from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const echterFetch = globalThis.fetch;
const ZEITGRENZE_MS = 120_000;

const EL_INBOUND = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
const GESPRAECH_S = 240;
const ENDE_NACH_S = 90;
const CAP_S = 400;
const NACHLAUF_VOR_CAP_S = 300;
const MINUTEN_BIS_MARKER = 2;
const EINMAL = 1;
const ZWEIMAL = 2;

function seedBudgetInboundCall(state, { answeredVorS }) {
  const call = ops.createCall(state, {
    direction: "inbound",
    from: INBOUND_FROM,
    to: INBOUND_TO,
    twilioSid: TRAEGER_SID,
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  call.startedAt = isoVor(answeredVorS);
  call.answeredAt = call.startedAt;
  ops.recordCostProfile(state, call.id, KOSTENPROFIL.TELNYX_INBOUND_BUDGET);
  return call;
}

function seedWartenderInboundCall(state) {
  const call = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  call.costProfile = EL_INBOUND;
  return call;
}

function seedRueckfallCall(state) {
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  ops.markInboundElFallback(state, call.id, new Date().toISOString());
  return call;
}

function seedOutboundElCall(state) {
  const call = ops.createCall(state, { direction: "outbound", from: INBOUND_TO, to: INBOUND_FROM, tenantId: BOOTSTRAP_TENANT_ID });
  call.elevenlabsConversationId = CONV_ID;
  call.startedAt = isoVor(GESPRAECH_S);
  call.answeredAt = call.startedAt;
  return call;
}

function seedZombie(state, { nachlaufVorS = null } = {}) {
  const call = seedInboundElCall(state, { answeredVorS: CAP_S, nachlaufVorS });
  call.maxDurationS = CAP_S;
  return call;
}

const fertig = async () => okAntwort(CONVERSATION_DONE_WITH_ANALYSIS);

const steuerungMitFolge = (folge) => () => ({
  endCall: async (sid) => folge.push(["endCall", sid]),
  endCallViaCallControl: async () => {},
});

function baueLifecycle({ harness, folge }) {
  const budgetTimers = [];
  const lifecycle = makeCallLifecycle({
    store: harness.store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: harness.callFinish.finishCall,
    releaseReserve: () => {},
    auflegen: auflegenUeber(steuerungMitFolge(folge)),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    endActiveCall: harness.el.endActiveCall,
    reattachActiveCallCore,
    cappedEndedAtMs: ops.cappedEndedAtMs,
    classifyCallTime: ops.classifyCallTime,
    setBudgetWatchTimer: (fn) => {
      budgetTimers.push(fn);
      return { unref() {} };
    },
  });
  return { lifecycle, budgetTimers };
}

function baueVoiceRoutes({ harness, lifecycle }) {
  return makeVoiceRoutes({
    ...voiceAttrappenOhneSignatur(),
    store: harness.store,
    config: withConfigNamespaces({ skipTwilioSignatureCheck: true }),
    lifecycle,
    finishCall: harness.callFinish.finishCall,
    webhookEvents: () => telnyxWebhookEvents,
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk,
  });
}

function baueCancelRoutes({ harness, folge }) {
  return makeCallRoutes({
    ...vorspannDiAttrappe(),
    ...callAttrappenBesitztJedenAnruf(null),
    store: harness.store,
    config: withConfigNamespaces({ multiTenant: false, elevenLabsOutbound: { enabled: false } }),
    outboundGates: [],
    voiceControl: steuerungMitFolge(folge),
    auflegen: auflegenUeber(steuerungMitFolge(folge)),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    elevenLabsHangUpAction,
    endActiveCall: harness.el.endActiveCall,
    billThunk,
    finishCall: harness.callFinish.finishCall,
  });
}

async function lausche(app) {
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function baueBank(state) {
  const harness = baueHarness(state);
  const folge = [];
  const { lifecycle } = baueLifecycle({ harness, folge });
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(baueVoiceRoutes({ harness, lifecycle }));
  app.use(baueCancelRoutes({ harness, folge }));
  const server = await lausche(app);
  const transkriptBeiBuchung = [];
  const { markBilled } = harness.store;
  harness.store.markBilled = (id) => {
    const { transcript } = harness.store.getCall(id);
    transkriptBeiBuchung.push(transcript.length);
    return markBilled(id);
  };
  return {
    harness,
    transkriptBeiBuchung,
    lifecycle,
    folge,
    traegerAuflegen: () => folge.filter(([art]) => art === "endCall").map(([, sid]) => sid),
    postStatus: (callId, status) =>
      echterFetch(`${server.url}/voice/status?callId=${callId}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ CallStatus: status }).toString(),
      }),
    postCancel: async (callId) => (await echterFetch(`${server.url}/api/calls/${callId}/cancel`, { method: "POST" })).json(),
    close: server.close,
  };
}

async function mitBank({ state, anbieter }, run) {
  const bank = await baueBank(state);
  try {
    await mitAnbieter({ state, anbieter }, () => run(bank));
  } finally {
    await bank.close();
  }
  return bank;
}

const einmalGebucht = (bank) => () => bank.harness.gebucht.length === EINMAL;

test("IEL-B5-3: elevenLabsHangUpAction liefert fuer Inbound-EL nie einen DELETE-Thunk, fuer denselben Call ohne Profil schon", () => {
  const state = ops.makeDefaultState();
  const endActiveCall = async () => {};
  for (const call of [seedInboundElCall(state, { answeredVorS: 1 }), seedRueckfallCall(state)])
    assert.equal(elevenLabsHangUpAction(endActiveCall, call), null);

  const ohneProfil = { ...seedInboundElCall(state, { answeredVorS: 1 }), costProfile: null };
  assert.equal(typeof elevenLabsHangUpAction(endActiveCall, ohneProfil), "function");
});

test("IEL-B5-5P: Positiv-Kontrolle - derselbe Status-Callback schliesst einen Budget-Inbound sofort ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const anbieter = makeAnbieter(fertig);

  await mitBank({ state, anbieter }, async (bank) => {
    await bank.postStatus(call.id, "completed");
    await warteBis(t, { quellen: [bank.harness.ereignisse] }, () => Boolean(call.billedAt));
  });

  assert.equal(anbieter.gets, 0);
  assert.equal(call.elNachlaufStartedAt, null);
});

test("IEL-B5-7: Poll -> Status - ein nach dem Abschluss eintreffender Status-Callback bucht und schreibt nichts mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    await laufend.harness.el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, einmalGebucht(laufend));
    await ruhe(RUHE_TAKTE);
    const getsVorStatus = anbieter.gets;
    await laufend.postStatus(call.id, "completed");
    await ruhe(RUHE_TAKTE);
    assert.equal(anbieter.gets, getsVorStatus);
  });

  assert.equal(bank.harness.gebucht.length, EINMAL);
  assert.equal(bank.harness.zusammenfassungen.length, EINMAL);
  assert.notEqual(call.status, "active");
  assert.equal(call.transcript.length, 0);
});

test("IEL-B5-9: Negativ-Tabelle - WARTET, RUECKFALL und Outbound-EL schliessen wie heute ab, ohne Marker und ohne Abruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  for (const seed of [seedWartenderInboundCall, seedRueckfallCall, seedOutboundElCall]) {
    const state = ops.makeDefaultState();
    const call = seed(state);
    const anbieter = makeAnbieter(fertig);

    await mitBank({ state, anbieter }, async (bank) => {
      await bank.postStatus(call.id, "completed");
      await warteBis(t, { quellen: [bank.harness.ereignisse] }, () => Boolean(call.billedAt));
    });

    assert.equal(call.elNachlaufStartedAt, null, seed.name);
    assert.equal(anbieter.gets, 0, seed.name);
  }
});

test("IEL-B5-11: Cap waehrend des Nachlaufs - Ende-Anker ist der Marker, gebucht wird nur die Carrier-Dauer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedZombie(state, { nachlaufVorS: NACHLAUF_VOR_CAP_S });
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    laufend.lifecycle.terminateExpiredCall(call).catch(() => undefined);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, einmalGebucht(laufend));
  });

  assert.equal(call.endedAt, call.elNachlaufStartedAt);
  assert.equal(voiceMinutesOf(call), MINUTEN_BIS_MARKER);
  assert.deepEqual(bank.traegerAuflegen(), [TRAEGER_SID]);
});

test("IEL-B5-11P: Positiv-Kontrolle - Budget-Inbound mit denselben Ankern behaelt den heutigen Cap-Anker", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedBudgetInboundCall(state, { answeredVorS: CAP_S });
  call.maxDurationS = CAP_S;
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    laufend.lifecycle.terminateExpiredCall(call).catch(() => undefined);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, () => Boolean(call.billedAt));
  });

  assert.equal(call.endedAt, new Date(Date.parse(call.answeredAt) + CAP_S * MS_PER_SECOND).toISOString());
  assert.equal(anbieter.gets, 0);
  assert.deepEqual(bank.traegerAuflegen(), [TRAEGER_SID]);
});

test("IEL-B5-14: cancel_call im Nachlauf - Ende-Anker ist der Marker", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S, nachlaufVorS: ENDE_NACH_S });
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    await laufend.postCancel(call.id);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, einmalGebucht(laufend));
  });

  assert.deepEqual(bank.traegerAuflegen(), [TRAEGER_SID]);
  assert.equal(call.endedAt, call.elNachlaufStartedAt);
});

test("IEL-B5-15: cancel_call WARTET - Traeger aufgelegt, kein Ergebnisabruf, Ende = jetzt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const teststartMs = Date.now();
  const state = ops.makeDefaultState();
  const call = seedWartenderInboundCall(state);
  const anbieter = makeAnbieter(fertig);
  let antwort;

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    antwort = await laufend.postCancel(call.id);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, einmalGebucht(laufend));
  });

  assert.deepEqual(antwort, { status: "cancelled" });
  assert.deepEqual(bank.traegerAuflegen(), [TRAEGER_SID]);
  assert.equal(anbieter.gets, 0);
  assert.ok(Date.parse(call.endedAt) >= teststartMs);
});

test("IEL-B5-16: cancel_call Budget-Inbound - Kurzantwort, kein Abruf, erst das Ende speichern, dann auflegen, dann buchen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = ops.makeDefaultState();
  const call = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const anbieter = makeAnbieter(fertig);
  let antwort;

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    const { store } = laufend.harness;
    const { beendeAnrufEinmal, markBilled } = store;
    store.beendeAnrufEinmal = (id, ende) => {
      laufend.folge.push(["Ende gespeichert", ende.status]);
      return beendeAnrufEinmal(id, ende);
    };
    store.markBilled = (id) => {
      laufend.folge.push(["markBilled"]);
      return markBilled(id);
    };
    antwort = await laufend.postCancel(call.id);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, () => Boolean(call.billedAt));
  });

  assert.deepEqual(antwort, { status: "cancelled" });
  assert.equal(anbieter.gets, 0);
  assert.deepEqual(bank.folge, [["Ende gespeichert", "cancelled"], ["endCall", TRAEGER_SID], ["markBilled"]]);
});

const SPAWN_CALL_ID = "call_iel_b5";
const FRISTEN_TAKT_MS = 40;
const FRISCH_BEANTWORTET_S = 5;
const KURZE_FRIST_S = 3600;

function gebundenerSeed({ answeredVorS = FRISCH_BEANTWORTET_S, maxDurationS = KURZE_FRIST_S, extra = {} } = {}) {
  const answeredAt = isoVor(answeredVorS);
  return seedState({
    settings: { allowSummaries: false },
    calls: [
      seedCall({
        id: SPAWN_CALL_ID,
        direction: "inbound",
        provider: "telnyx",
        from: INBOUND_FROM,
        to: INBOUND_TO,
        twilioSid: TRAEGER_SID,
        answeredAt,
        startedAt: answeredAt,
        maxDurationS,
        costProfile: EL_INBOUND,
        elevenlabsConversationId: CONV_ID,
        elBoundAt: new Date().toISOString(),
        fristAbfrageAt: answeredAt,
        ...extra,
      }),
    ],
  });
}

async function mitServer({ env, seed }, run) {
  const attrappe = await starteAnbieterAttrappe();
  const srv = await starteHermesAufPglite({
    env: { ELEVENLABS_API_BASE: attrappe.url, ELEVENLABS_API_KEY: "test-key", FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS), ...env },
    seed,
  });
  try {
    await run({ srv, attrappe });
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

const spawnCall = (stand) => stand.calls.find((eintrag) => eintrag.id === SPAWN_CALL_ID);
const standMit = (srv, pruefung) => async () => {
  const stand = await srv.leseSpeicher();
  return pruefung(stand) && stand;
};
const postSpawnStatus = (srv, status) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${SPAWN_CALL_ID}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: status }).toString(),
  });
const zeilenMit = (srv, marke) => srv.stdout.split(marke).length - EINMAL;

test("IEL-B5-18: Neustart waehrend RUECKFALL - Status-Callback schliesst wie heute ab, kein Abruf, kein Marker", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = gebundenerSeed({ extra: { elFallbackAt: new Date().toISOString() } });
  await mitServer({ env: {}, seed }, async ({ srv, attrappe }) => {
    await postSpawnStatus(srv, "completed");
    const erster = spawnCall(await srv.warteBis(t, standMit(srv, (state) => Boolean(spawnCall(state).billedAt))));
    await postSpawnStatus(srv, "completed");
    await srv.warteBis(t, () => zeilenMit(srv, "[voice/status]") >= ZWEIMAL);

    const call = spawnCall(await srv.leseSpeicher());
    assert.equal(attrappe.gets().length, 0);
    assert.equal(call.status, "completed");
    assert.equal(call.billedAt, erster.billedAt);
    assert.equal(call.elNachlaufStartedAt, null);
  });
});

async function meldeEndeAmStatusweg(t, status) {
  const state = ops.makeDefaultState();
  const call = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const endeSchreiben = [];
  const bank = await mitBank({ state, anbieter: makeAnbieter(fertig) }, async (laufend) => {
    const { store } = laufend.harness;
    const { beendeAnrufEinmal } = store;
    store.beendeAnrufEinmal = (id, ende) => {
      endeSchreiben.push([id, ende.status]);
      return beendeAnrufEinmal(id, ende);
    };
    await laufend.postStatus(call.id, status);
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, () => Boolean(call.billedAt));
  });
  return { call, endeSchreiben, buchungen: bank.harness.gebucht.length, aufgelegt: bank.traegerAuflegen() };
}

test("Abschluss-Eingang: die Endemeldung completed schliesst als completed ohne Fehlergrund ab, bucht einmal und legt nicht selbst auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, endeSchreiben, buchungen, aufgelegt } = await meldeEndeAmStatusweg(t, "completed");

  assert.deepEqual(endeSchreiben, [[call.id, "completed"]]);
  assert.equal(call.status, "completed");
  assert.ok(call.endedAt);
  assert.equal(call.failureReason, null);
  assert.equal(buchungen, EINMAL);
  assert.deepEqual(aufgelegt, []);
});

test("Abschluss-Eingang: die Endemeldung busy schliesst als failed mit dem Grund busy ab und bucht einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, endeSchreiben, buchungen, aufgelegt } = await meldeEndeAmStatusweg(t, "busy");

  assert.deepEqual(endeSchreiben, [[call.id, "failed"]]);
  assert.equal(call.status, "failed");
  assert.equal(call.failureReason, "busy");
  assert.equal(buchungen, EINMAL);
  assert.deepEqual(aufgelegt, []);
});

test("Abschluss-Eingang: ein schon abgebrochener Anruf bekommt durch die spaete Endemeldung weder ein zweites Ende noch eine Buchung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const abgebrochenUm = isoVor(ENDE_NACH_S);
  const state = ops.makeDefaultState();
  const abgebrochen = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  ops.setCallEndedAt(state, abgebrochen.id, "cancelled", abgebrochenUm);
  const danach = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });

  const bank = await mitBank({ state, anbieter: makeAnbieter(fertig) }, async (laufend) => {
    await laufend.postStatus(abgebrochen.id, "completed");
    await laufend.postStatus(danach.id, "completed");
    await warteBis(t, { quellen: [laufend.harness.ereignisse] }, () => Boolean(danach.billedAt));
  });

  assert.equal(abgebrochen.status, "cancelled");
  assert.equal(abgebrochen.endedAt, abgebrochenUm);
  assert.equal(abgebrochen.billedAt ?? null, null, "abgerechnet wird dort, wo das Ende gespeichert wurde");
  assert.equal(bank.harness.gebucht.length, EINMAL, "gebucht ist nur der danach beendete Anruf");
});
