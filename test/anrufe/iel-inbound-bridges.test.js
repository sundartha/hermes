import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import {
  EL_BINDING_AFTER_ANSWER_MS,
  EL_BRIDGE_START_DEADLINE_MS,
  aeussereRestfristMs,
  makeInboundBridges,
  umleitenOderAuflegen,
} from "../../src/anrufe/eingang.ts";
import * as ops from "../../src/store/state-ops.js";
import { captureConsole, seedCall, seedState, storeOpsFacade } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { starteAttrappe } from "./attrappen-server.js";
import { CONV_ID, INBOUND_FROM, INBOUND_TO, TRAEGER_SID, seedWartenderElCall } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const OFFSET_MS = 5000;
const FRISCH_BEANTWORTET_S = 1;
const UNLESBAR = "kein-zeitpunkt";
const BEIDE_FRISTEN = 2;
const HTTP_SERVER_FEHLER = 500;
const BIS_ZUM_NAECHSTEN_VERSUCH_MS = 61_000;

function baueBruecken(state, { nowMs } = {}) {
  const umleitungen = [];
  const fristen = [];
  const ereignisse = new EventEmitter();
  const bridges = makeInboundBridges({
    store: {
      ...storeOpsFacade(state),
      setzeUebergabeFrist: async (frist) => {
        fristen.push(frist.faelligAt);
        ereignisse.emit("aenderung", "frist");
      },
    },
    umleiten: (auftrag) => umleitungen.push(auftrag),
    now: () => nowMs,
  });
  return { bridges, umleitungen, fristen, ereignisse };
}

function wartenderZustand() {
  const state = ops.makeDefaultState();
  const call = seedWartenderElCall(state, { answeredVorS: FRISCH_BEANTWORTET_S });
  return { state, call, nowMs: Date.parse(call.answeredAt) + OFFSET_MS };
}

test("IEL-B6-22: ist der Anrufer mit ElevenLabs verbunden, steht am Anruf keine Uebergabe-Frist mehr, und niemand wird umgeleitet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { state, call, nowMs } = wartenderZustand();
  const { bridges, umleitungen, fristen, ereignisse } = baueBruecken(state, { nowMs });
  bridges.armDeadlines(call.id);
  bridges.armBindingDeadline(call.id);
  bridges.clearDeadlines(call.id);
  await warteBis(t, { quellen: [ereignisse] }, () => fristen.length >= BEIDE_FRISTEN + 1);
  assert.equal(fristen.length, BEIDE_FRISTEN + 1);
  assert.equal(fristen.at(-1), null);
  assert.deepEqual(umleitungen, []);
});

const NICHT_UMZULEITEN = [
  {
    anruf: "mit ElevenLabs verbundener",
    versetze: (state, call) => ops.bindInboundElConversation(state, call.id, { conversationId: CONV_ID, nowIso: new Date().toISOString() }),
  },
  { anruf: "schon umgeleiteter", versetze: (state, call) => ops.markInboundElFallback(state, call.id, new Date().toISOString()) },
  { anruf: "abgebrochener", versetze: (state, call) => ops.endCallRecord(state, call.id, "cancelled") },
  { anruf: "beendeter", versetze: (state, call) => ops.endCallRecord(state, call.id, "completed") },
  { anruf: "ohne ElevenLabs gefuehrter", versetze: (_state, call) => Object.assign(call, { costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET }) },
  { anruf: "unbekannter", versetze: (state) => Object.assign(state, { calls: [] }) },
];

for (const { anruf, versetze } of NICHT_UMZULEITEN)
  test(`IEL-B6-23: laeuft die Uebergabe-Frist ab, wird ein ${anruf} Anruf nicht umgeleitet`, async () => {
    const { state, call, nowMs } = wartenderZustand();
    const { bridges, umleitungen } = baueBruecken(state, { nowMs });
    versetze(state, call);
    await bridges.uebergabeDurchLauf(call.id);
    assert.deepEqual(umleitungen, []);
  });

test("IEL-B6-25: unlesbares answeredAt -> Restfrist 0 (sofort faellig, nie Stille)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { state, call, nowMs } = wartenderZustand();
  call.answeredAt = UNLESBAR;
  assert.equal(aeussereRestfristMs(call, nowMs), 0);
  const { bridges, fristen, ereignisse } = baueBruecken(state, { nowMs });
  bridges.armDeadlines(call.id);
  await warteBis(t, { quellen: [ereignisse] }, () => fristen.length >= 1);
  assert.deepEqual(fristen, [new Date(nowMs).toISOString()]);
});

const WIRKUNG_URL = "https://agent.test/voice/el-rueckfall?callId=call_w&quelle=frist";
const WIRKUNG_CALL = Object.freeze({ id: "call_w", provider: "telnyx", twilioSid: TRAEGER_SID });

function wirkungsAttrappe({ port }) {
  const aufrufe = { umgeleitet: [], aufgelegt: [] };
  const endCarrierCall = async (callId) => {
    aufrufe.aufgelegt.push(callId);
  };
  const voiceControl = () => port(aufrufe);
  return { aufrufe, lauf: () => umleitenOderAuflegen({ voiceControl, endCarrierCall, call: WIRKUNG_CALL, url: WIRKUNG_URL }) };
}

test("IEL-B6-27a: Port mit redirectCall -> Umleitung mit (twilioSid, url), kein Auflegen", async () => {
  const { aufrufe, lauf } = wirkungsAttrappe({
    port: (log) => ({ redirectCall: async (sid, url) => log.umgeleitet.push([sid, url]) }),
  });
  await lauf();
  assert.deepEqual(aufrufe.umgeleitet, [[TRAEGER_SID, WIRKUNG_URL]]);
  assert.deepEqual(aufrufe.aufgelegt, []);
});

test("IEL-B6-27b: redirectCall wirft oder fehlt -> Auflegen des Traeger-Beins", async () => {
  const ports = [
    () => ({ redirectCall: async () => Promise.reject(new Error("umleitung-defekt")) }),
    () => ({ endCall: async () => {} }),
  ];
  for (const port of ports) {
    const { aufrufe, lauf } = wirkungsAttrappe({ port });
    await captureConsole(lauf);
    assert.deepEqual(aufrufe.aufgelegt, [WIRKUNG_CALL.id]);
  }
});

const SPAWN_CALL_ID = "call_iel_b6_frist";
const PUFFER_MS = 5000;
const SPAWN_MAX_DAUER_S = 600;

const abgelaufenSeit = () => new Date(Date.now() - EL_BRIDGE_START_DEADLINE_MS - PUFFER_MS).toISOString();

function abgelaufenerSeed(answeredAt) {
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
        maxDurationS: SPAWN_MAX_DAUER_S,
        costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
      }),
    ],
  });
}

const FRISCH_ABLAGE_S = 1;

function baueBrueckenMitAblage({ lesen, state }) {
  const fristen = [];
  const umleitungen = [];
  const ereignisse = new EventEmitter();
  const bridges = makeInboundBridges({
    store: {
      getCall: () => null,
      leseCallUngebunden: lesen,
      load: () => state,
      setzeUebergabeFrist: async (frist) => {
        fristen.push(frist.faelligAt);
        ereignisse.emit("aenderung", "frist");
      },
    },
    umleiten: (auftrag) => umleitungen.push(auftrag),
    now: () => Date.parse(state.calls[0].answeredAt) + OFFSET_MS,
  });
  return { bridges, fristen, umleitungen, ereignisse };
}

function ablageZustand() {
  const state = ops.makeDefaultState();
  const call = seedWartenderElCall(state, { answeredVorS: FRISCH_ABLAGE_S });
  return { state, call };
}

const naechsterTakt = () => new Promise((fertig) => setImmediate(fertig));

test("Ablage-Lesung 1: armDeadlines liest den Anruf aus der Ablage, auch wenn getCall ihn nicht kennt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { state, call } = ablageZustand();
  const { bridges, fristen, ereignisse } = baueBrueckenMitAblage({ state, lesen: async (id) => (id === call.id ? call : null) });
  bridges.armDeadlines(call.id);
  await warteBis(t, { quellen: [ereignisse] }, () => fristen.length >= 1);
  assert.deepEqual(fristen, [new Date(Date.parse(call.answeredAt) + OFFSET_MS + EL_BRIDGE_START_DEADLINE_MS - OFFSET_MS).toISOString()]);
});

test("Ablage-Lesung 2: ein Anruf, den die Ablage nicht kennt, bekommt keine Uebergabe-Frist", async () => {
  const { state, call } = ablageZustand();
  const { bridges, fristen } = baueBrueckenMitAblage({ state, lesen: async () => null });
  bridges.armDeadlines(call.id);
  bridges.armBindingDeadline(call.id);
  await naechsterTakt();
  assert.deepEqual(fristen, []);
});

test("Ablage-Lesung 5: scheitert die Ablage-Lesung beim Armieren, bleibt Frist und Umleitung aus und nichts wirft", async () => {
  const { state, call } = ablageZustand();
  const { bridges, fristen, umleitungen } = baueBrueckenMitAblage({
    state,
    lesen: async () => {
      throw new Error("Ablage nicht erreichbar");
    },
  });
  bridges.armBindingDeadline(call.id);
  await naechsterTakt();
  assert.deepEqual(fristen, []);
  assert.deepEqual(umleitungen, []);
});

const UB_MANDANT = "t_uebergabe_bruecken";
const UB_JETZT = Date.parse("2030-01-01T12:00:00.000Z");
const UB_UEBERNAHME_MS = 15000;
const UB_ANGENOMMEN_VOR_MS = 5000;

function ubAnruf(zusatz = {}) {
  return {
    id: "call_ub",
    tenantId: UB_MANDANT,
    status: "active",
    costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
    answeredAt: new Date(UB_JETZT - UB_ANGENOMMEN_VOR_MS).toISOString(),
    provider: "telnyx",
    twilioSid: "CA_ub",
    ...zusatz,
  };
}

function ubBaue({ anruf = ubAnruf(), schreibenScheitert = false } = {}) {
  const betrieb = { frist: [], umgeleitet: [], ereignisse: new EventEmitter() };
  const store = {
    getCall: () => anruf,
    leseCallUngebunden: async () => anruf,
    load: () => ({ calls: [anruf] }),
    setzeUebergabeFrist: async (frist) => {
      if (schreibenScheitert) throw new Error("db weg");
      betrieb.frist.push(frist);
      betrieb.ereignisse.emit("aenderung", "frist");
    },
  };
  const bruecken = makeInboundBridges({
    store,
    umleiten: (auftrag) => betrieb.umgeleitet.push(auftrag),
    now: () => UB_JETZT,
    uebernahmeMs: UB_UEBERNAHME_MS,
  });
  return { betrieb, bruecken };
}

const ubTick = () => new Promise((erfuellen) => setImmediate(erfuellen));

test("Uebergabe-Frist schreiben: die aeussere Frist steht als Frist an der Anrufzeile, aeussere Restfrist plus Uebernahmezeit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { betrieb, bruecken } = ubBaue();
  bruecken.armDeadlines("call_ub");
  await warteBis(t, { quellen: [betrieb.ereignisse] }, () => betrieb.frist.length >= 1);
  const erwartet = UB_JETZT - UB_ANGENOMMEN_VOR_MS + EL_BRIDGE_START_DEADLINE_MS + UB_UEBERNAHME_MS;
  assert.deepEqual(betrieb.frist, [{ callId: "call_ub", tenantId: UB_MANDANT, faelligAt: new Date(erwartet).toISOString() }]);
});

test("Uebergabe-Frist schreiben: die innere Frist nach Annahme steht als Frist an der Anrufzeile, jetzt plus Bindungsfrist plus Uebernahmezeit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { betrieb, bruecken } = ubBaue();
  bruecken.armBindingDeadline("call_ub");
  await warteBis(t, { quellen: [betrieb.ereignisse] }, () => betrieb.frist.length >= 1);
  const erwartet = UB_JETZT + EL_BINDING_AFTER_ANSWER_MS + UB_UEBERNAHME_MS;
  assert.deepEqual(betrieb.frist, [{ callId: "call_ub", tenantId: UB_MANDANT, faelligAt: new Date(erwartet).toISOString() }]);
});

test("Uebergabe-Frist schreiben: ohne Uebernahmezeit steht die Frist auf dem Fristzeitpunkt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const betrieb = { frist: [] };
  const ereignisse = new EventEmitter();
  const setzeUebergabeFrist = async (frist) => {
    betrieb.frist.push(frist);
    ereignisse.emit("aenderung", "frist");
  };
  const bruecken = makeInboundBridges({
    store: { getCall: () => ubAnruf(), load: () => ({ calls: [] }), setzeUebergabeFrist },
    umleiten: () => {},
    now: () => UB_JETZT,
  });
  bruecken.armBindingDeadline("call_ub");
  await warteBis(t, { quellen: [ereignisse] }, () => betrieb.frist.length >= 1);
  assert.equal(betrieb.frist[0].faelligAt, new Date(UB_JETZT + EL_BINDING_AFTER_ANSWER_MS).toISOString());
});

test("Laesst sich die Uebergabe-Frist nicht speichern, wird der wartende Anrufer trotzdem umgeleitet", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, bruecken } = ubBaue({ schreibenScheitert: true });
  bruecken.armBindingDeadline("call_ub");
  await ubTick();
  await bruecken.uebergabeDurchLauf("call_ub");
  assert.deepEqual(betrieb.umgeleitet.map(({ call }) => call.id), ["call_ub"]);
});

test("Laeuft die Uebergabe-Frist eines wartenden Anrufers ab, wird er auf den Rueckfall-Pfad mit der Quelle frist umgeleitet", async () => {
  const anruf = ubAnruf();
  const { betrieb, bruecken } = ubBaue({ anruf });
  await bruecken.uebergabeDurchLauf("call_ub");
  assert.deepEqual(betrieb.umgeleitet, [{ call: anruf, rueckfallUrl: "/voice/el-rueckfall?callId=call_ub&quelle=frist" }]);
});

test("Uebergabe durch den Lauf: ein Lesefehler wird nicht als nichts faellig verschluckt", async () => {
  const bruecken = makeInboundBridges({
    store: { getCall: () => null, load: () => ({ calls: [] }), leseCallUngebunden: async () => Promise.reject(new Error("db weg")) },
    umleiten: () => {},
    setTimer: () => ({}),
    now: () => UB_JETZT,
  });
  await assert.rejects(() => bruecken.uebergabeDurchLauf("call_ub"), /db weg/);
});

async function starteStoerendesTelnyx() {
  const befehle = [];
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const teile = [];
    for await (const teil of anfrage) teile.push(teil);
    if (anfrage.method === "POST") {
      const angaben = new URLSearchParams(Buffer.concat(teile).toString());
      befehle.push(angaben.has("Url") ? "umleiten" : "auflegen");
    }
    antwort.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    antwort.end("{}");
  });
  return { ...attrappe, befehle };
}

test("Nimmt Telnyx bei einem wartenden Anrufer weder das Umleiten noch das Auflegen an, schickt Hermes im naechsten Lauf beide Befehle noch einmal", { timeout: ZEITGRENZE_MS }, async () => {
  const telnyx = await starteStoerendesTelnyx();
  const answeredAt = abgelaufenSeit();
  const srv = await starteHermesAufTestdatenbank({
    env: { ...serverUhrUmgebung(BIS_ZUM_NAECHSTEN_VERSUCH_MS), TELNYX_API_BASE: telnyx.url, TELNYX_API_KEY: "test-key", TELNYX_ACCOUNT_SID: "AC_uebergabe" },
    seed: abgelaufenerSeed(answeredAt),
  });
  try {
    await srv.hintergrund.anhalten();
    await setzeFrist(srv.sql, { callId: SPAWN_CALL_ID, art: "uebergabe", um: answeredAt });
    await srv.hintergrund.starte("fristen");
    assert.deepEqual(telnyx.befehle, ["umleiten", "auflegen"]);
    await stelleServerUhrVor(srv);
    await srv.hintergrund.starte("fristen");
    assert.deepEqual(telnyx.befehle, ["umleiten", "auflegen", "umleiten", "auflegen"]);
  } finally {
    await srv.stop();
    await telnyx.close();
  }
});

test("umleitenOderAuflegen meldet true bei Umleitung und bei Auflegen als Ersatz, false wenn auch das Auflegen scheitert", async () => {
  const call = { id: "call_rueck", provider: "telnyx", twilioSid: "sid_rueck" };
  const url = "https://agent.test/voice/el-rueckfall";
  const geht = { redirectCall: async () => {} };
  const kaputt = { redirectCall: () => Promise.reject(new Error("x")) };
  const ergebnis = [];
  await captureConsole(async () => {
    ergebnis.push(await umleitenOderAuflegen({ voiceControl: () => geht, endCarrierCall: async () => {}, call, url }));
    ergebnis.push(await umleitenOderAuflegen({ voiceControl: () => kaputt, endCarrierCall: async () => {}, call, url }));
    ergebnis.push(await umleitenOderAuflegen({ voiceControl: () => kaputt, endCarrierCall: () => Promise.reject(new Error("y")), call, url }));
  });
  assert.deepEqual(ergebnis, [true, true, false]);
});
