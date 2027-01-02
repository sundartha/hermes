import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { cappedEndedAtMs, classifyCallTime } from "../../src/begriffe/anrufdauer.ts";
import * as ops from "../gemeinsam/anrufzustand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { makeCallLifecycle, billThunk, elevenLabsHangUpAction, hangUpAction, reattachActiveCall as reattachActiveCallCore } from "../../src/anrufe/eingang.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { MS_PER_SECOND, jetztDatum, offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import {
  callAttrappenBesitztJedenAnruf,
  voiceAttrappenOhneSignatur,
} from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  CONV_ID,
  INBOUND_FROM,
  INBOUND_TO,
  TRAEGER_SID,
  baueHarness,
  isoVor,
  makeAnbieter,
  mitAnbieter,
  okAntwort,
  seedInboundElCall,
} from "../_iel-inbound-harness.js";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const echterFetch = globalThis.fetch;
const ZEITGRENZE_MS = 120_000;
const EINE_MINUTE_MS = 60_000;

steuereTestUhr({ art: "anhalten" });

const EL_INBOUND = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
const GESPRAECH_S = 240;
const ENDE_NACH_S = 90;
const CAP_S = 400;
const EINMAL = 1;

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
  ops.markInboundElFallback(state, call.id, jetztDatum().toISOString());
  return call;
}

function seedOutboundElCall(state) {
  const call = ops.createCall(state, { direction: "outbound", from: INBOUND_TO, to: INBOUND_FROM, tenantId: BOOTSTRAP_TENANT_ID });
  call.elevenlabsConversationId = CONV_ID;
  call.startedAt = isoVor(GESPRAECH_S);
  call.answeredAt = call.startedAt;
  return call;
}

const fertig = async () => okAntwort(CONVERSATION_DONE_WITH_ANALYSIS);

const steuerungMit = (beimAuflegen) => () => ({
  endCall: async (sid) => beimAuflegen(sid),
  endCallViaCallControl: async () => {},
});

function baueLifecycle({ harness, beimAuflegen }) {
  return makeCallLifecycle({
    store: harness.store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: harness.callFinish.finishCall,
    releaseReserve: () => {},
    auflegen: auflegenUeber(steuerungMit(beimAuflegen)),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    endActiveCall: harness.el.endActiveCall,
    reattachActiveCallCore,
    cappedEndedAtMs,
    classifyCallTime,
    setBudgetWatchTimer: () => ({ unref() {} }),
  });
}

function baueVoiceRoutes({ harness, lifecycle }) {
  return makeVoiceRoutes({
    ...voiceAttrappenOhneSignatur(),
    store: harness.store,
    config: withConfigNamespaces({ skipTwilioSignatureCheck: true }),
    lifecycle,
    finishCall: harness.callFinish.finishCall,
    webhookEvents,
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk,
  });
}

function baueCancelRoutes({ harness, beimAuflegen }) {
  return makeCallRoutes({
    ...vorspannDiAttrappe(),
    ...callAttrappenBesitztJedenAnruf(null),
    store: harness.store,
    config: withConfigNamespaces({ multiTenant: false, elevenLabsOutbound: { enabled: false } }),
    outboundGates: [],
    voiceControl: steuerungMit(beimAuflegen),
    auflegen: auflegenUeber(steuerungMit(beimAuflegen)),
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

async function baueBank(state, { vorDemAuflegen = () => {} }) {
  const harness = baueHarness(state);
  const aufgelegt = [];
  const beimAuflegen = (sid) => {
    vorDemAuflegen();
    aufgelegt.push(sid);
  };
  const lifecycle = baueLifecycle({ harness, beimAuflegen });
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(baueVoiceRoutes({ harness, lifecycle }));
  app.use(baueCancelRoutes({ harness, beimAuflegen }));
  const server = await lausche(app);
  return {
    harness,
    lifecycle,
    traegerAuflegen: () => aufgelegt,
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

async function mitBank({ state, anbieter, vorDemAuflegen }, run) {
  const bank = await baueBank(state, { vorDemAuflegen });
  try {
    await mitAnbieter({ state, anbieter }, () => run(bank));
  } finally {
    await bank.close();
  }
  return bank;
}

test("IEL-B5-3: elevenLabsHangUpAction liefert fuer Inbound-EL nie einen DELETE-Thunk, fuer denselben Call ohne Profil schon", () => {
  const state = ops.makeDefaultState();
  const endActiveCall = async () => {};
  for (const call of [seedInboundElCall(state, { answeredVorS: 1 }), seedRueckfallCall(state)])
    assert.equal(elevenLabsHangUpAction(endActiveCall, call), null);

  const ohneProfil = { ...seedInboundElCall(state, { answeredVorS: 1 }), costProfile: null };
  assert.equal(typeof elevenLabsHangUpAction(endActiveCall, ohneProfil), "function");
});

const abschlussVon = ({ status, endedAt, billedAt, transcript }) => ({ status, endedAt, billedAt, transcript });

test("IEL-B5-7: trifft nach dem Abschluss noch eine Endemeldung ein, aendern sich Status, Ende und Buchung nicht", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const call = seedInboundElCall(state, { answeredVorS: GESPRAECH_S });
  const anbieter = makeAnbieter(fertig);
  const fertigGemeldetUm = jetztDatum().toISOString();
  const abgeschlossen = { status: "completed", endedAt: fertigGemeldetUm, billedAt: fertigGemeldetUm, transcript: [] };

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    await laufend.harness.einLauf(call.id);
    await offeneArbeitAbwarten();
    assert.deepEqual(abschlussVon(call), abgeschlossen);
    steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
    await laufend.postStatus(call.id, "busy");
    await offeneArbeitAbwarten();
  });

  assert.deepEqual(abschlussVon(call), abgeschlossen);
  assert.deepEqual(bank.harness.gebucht, [4]);
  assert.equal(anbieter.gets, EINMAL);
});

test("IEL-B5-9: Ein wartender, ein zurueckgefallener und ein ausgehender Anruf enden mit der Endemeldung, werden je einmal gebucht, und Hermes fragt ElevenLabs nicht", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const anrufe = { wartet: seedWartenderInboundCall(state), rueckfall: seedRueckfallCall(state), ausgehend: seedOutboundElCall(state) };
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    for (const { id } of Object.values(anrufe)) await laufend.postStatus(id, "completed");
    await offeneArbeitAbwarten();
  });

  for (const [art, call] of Object.entries(anrufe)) assert.equal(call.status, "completed", art);
  assert.deepEqual(bank.harness.gebucht, [4, 4, 4]);
  assert.equal(anbieter.gets, 0);
});

test("IEL-B5-11P: Budget-Inbound endet am Cap-Anker", { timeout: ZEITGRENZE_MS }, async (t) => {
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

test("IEL-B5-15: bricht der Kunde einen wartenden eingehenden Anruf ab, legt Hermes auf, fragt kein Ergebnis ab, und der Anruf endet genau in diesem Moment", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const call = seedWartenderInboundCall(state);
  const anbieter = makeAnbieter(fertig);
  steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
  const abgebrochenUm = jetztDatum().toISOString();
  let antwort;

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    antwort = await laufend.postCancel(call.id);
    await offeneArbeitAbwarten();
  });

  assert.deepEqual(antwort, { status: "cancelled" });
  assert.equal(call.endedAt, abgebrochenUm);
  assert.deepEqual(bank.harness.gebucht, [5]);
  assert.deepEqual(bank.traegerAuflegen(), [TRAEGER_SID]);
  assert.equal(anbieter.gets, 0);
});

test("IEL-B5-16: Bricht der Kunde ein Gespraech ab, ist das Ende gespeichert, bevor Hermes auflegt, und gebucht wird danach genau einmal", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const call = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const anbieter = makeAnbieter(fertig);
  const standBeimAuflegen = [];
  const vorDemAuflegen = () => standBeimAuflegen.push({ status: call.status, gebucht: Boolean(call.billedAt) });
  let antwort;

  const bank = await mitBank({ state, anbieter, vorDemAuflegen }, async (laufend) => {
    antwort = await laufend.postCancel(call.id);
    await offeneArbeitAbwarten();
  });

  assert.deepEqual(antwort, { status: "cancelled" });
  assert.deepEqual(standBeimAuflegen, [{ status: "cancelled", gebucht: false }]);
  assert.deepEqual(bank.harness.gebucht, [4]);
  assert.equal(anbieter.gets, 0);
});

test("Abschluss-Eingang: Die Endemeldung completed endet ohne Fehlergrund, busy als failed mit dem Grund busy; beides wird einmal gebucht, und Hermes legt weder auf noch fragt es ElevenLabs", { timeout: ZEITGRENZE_MS }, async () => {
  const state = ops.makeDefaultState();
  const regulaer = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const besetzt = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  const gemeldetUm = jetztDatum().toISOString();
  const anbieter = makeAnbieter(fertig);

  const bank = await mitBank({ state, anbieter }, async (laufend) => {
    await laufend.postStatus(regulaer.id, "completed");
    await laufend.postStatus(besetzt.id, "busy");
    await offeneArbeitAbwarten();
  });

  const endeVon = ({ status, failureReason, endedAt }) => ({ status, failureReason, endedAt });
  assert.deepEqual(endeVon(regulaer), { status: "completed", failureReason: null, endedAt: gemeldetUm });
  assert.deepEqual(endeVon(besetzt), { status: "failed", failureReason: "busy", endedAt: gemeldetUm });
  assert.deepEqual(bank.harness.gebucht, [4, 4]);
  assert.deepEqual(bank.traegerAuflegen(), []);
  assert.equal(anbieter.gets, 0);
});

test("Abschluss-Eingang: ein schon abgebrochener Anruf bekommt durch die spaete Endemeldung weder ein zweites Ende noch eine Buchung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const abgebrochenUm = isoVor(ENDE_NACH_S);
  const state = ops.makeDefaultState();
  const abgebrochen = seedBudgetInboundCall(state, { answeredVorS: GESPRAECH_S });
  ops.setCallEndedAt(state, abgebrochen.id, { status: "cancelled", endedAt: abgebrochenUm });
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
