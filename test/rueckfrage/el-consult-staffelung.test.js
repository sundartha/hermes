import { test } from "node:test";
import assert from "node:assert/strict";
import { makeConsultRaised, CONSULT_RESULT } from "../../src/conversation/consult-raised.ts";
import { CONSULT_STATUS, CONSULT_TIMEOUT_REASON, CONSULT_ANSWER } from "../../src/begriffe/rueckfrage.ts";
import * as ops from "../../src/store/state-ops.js";
import { jetztDatum, jetztMs, loescheWecker, stelleWecker } from "../../src/utils/zeitquelle.ts";
import { BEENDET, OFFEN, uhrAnhalten, uhrVorstellen, zaehleRunden } from "./warten-mit-stehender-uhr.js";

uhrAnhalten();

const STAGES = Object.freeze({ deliveryDeadlineMs: 60, ackDeadlineMs: 120, answerDeadlineMs: 240 });
const TICK_MS = 10;
const LETZTE_MILLISEKUNDE = 1;

const FRUEH_MARKIERT_MS = 20;
const ANTWORT_VOR_QUITTUNGSFRIST_MS = 90;
const ANTWORT_NACH_QUITTUNGSFRIST_MS = 170;

const CALL_ID = "call_staffelung";
const CONSULT_ID = "c0";
const QUESTION = "Darf ich den Termin bestaetigen?";

function seedActiveCall(state) {
  state.calls.push({
    id: CALL_ID,
    status: "active",
    consults: [],
    context: { key_facts: [] },
    answeredAt: new Date(0).toISOString(),
  });
}

function storeDouble(t, { zustellenNachMs = null, quittierenNachMs = null, antwortNachMs = null } = {}) {
  const state = { calls: [] };
  seedActiveCall(state);
  const aufrufe = [];
  const runden = zaehleRunden();

  function consult() {
    const call = ops.getCall(state, CALL_ID);
    return call.consults.find((eintrag) => eintrag.id === CONSULT_ID);
  }

  function nach(ms, ereignis) {
    if (ms === null) return;
    const wecker = stelleWecker(ereignis, ms);
    t.after(() => loescheWecker(wecker));
  }

  nach(zustellenNachMs, () => { consult().askDeliveredAt = jetztDatum().toISOString(); });
  nach(quittierenNachMs, () => {
    const eintrag = consult();
    eintrag.askDeliveredAt ||= jetztDatum().toISOString();
    eintrag.ackedAt = jetztDatum().toISOString();
  });
  nach(antwortNachMs, () => {
    ops.answerConsult(state, CALL_ID, {
      eventId: CONSULT_ID,
      facts: ["Donnerstag ab 15 Uhr passt."],
      nowMs: jetztMs(),
      openMs: 999_999,
    });
  });
  t.after(() => state.calls.splice(0));

  const store = {
    expireOpenConsults: async (callId) => ops.expireOpenConsults(state, callId).call,
    getCall: (callId) => {
      runden.melden();
      return ops.getCall(state, callId);
    },
    emitConsult: (callId, questions) => ops.emitConsult(state, callId, questions).call,
    advanceInCallConsult: (callId, input) => ops.advanceInCallConsult(state, callId, input).wait,
    timeOutStagedConsult: (callId, input) => {
      aufrufe.push({ consultId: input.consultId, reason: input.reason, stageMs: input.stageMs });
      return ops.timeOutStagedConsult(state, callId, input);
    },
  };
  return { state, store, aufrufe, runden };
}

async function rueckfrageStellen({ store, runden }, { question = QUESTION, isDraining } = {}) {
  const onConsultRaised = makeConsultRaised({ store, isDraining, stages: STAGES, tickMs: TICK_MS });
  const ergebnis = onConsultRaised({ callId: CALL_ID, question });
  let vergangenMs = 0;
  const standSofort = await runden.standNachGanzerRunde(ergebnis);
  return {
    ergebnis,
    standSofort,
    standNach(ms) {
      uhrVorstellen(ms - vergangenMs);
      vergangenMs = ms;
      return runden.standNachGanzerRunde(ergebnis);
    },
  };
}

async function endetGenauNach(rueckfrage, ms) {
  assert.equal(await rueckfrage.standNach(ms - LETZTE_MILLISEKUNDE), OFFEN, `eine Millisekunde vor ${ms} ms wartet die Rueckfrage noch`);
  assert.equal(await rueckfrage.standNach(ms), BEENDET, `nach ${ms} ms endet das Warten`);
  return rueckfrage.ergebnis;
}

test("P2-1: ohne pollenden Client endet der Halt genau an der Zustellfrist", async (t) => {
  const doppel = storeDouble(t);
  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetGenauNach(rueckfrage, STAGES.deliveryDeadlineMs);
  assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  assert.equal(doppel.aufrufe.length, 1, "timeOutStagedConsult genau einmal aufgerufen");
  assert.equal(doppel.aufrufe[0].stageMs, STAGES.deliveryDeadlineMs);
});

test("P2-2: zugestellt, nicht quittiert - Abbruch genau an der Quittungsfrist", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t, { zustellenNachMs: FRUEH_MARKIERT_MS }));
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  assert.equal(await rueckfrage.standNach(STAGES.deliveryDeadlineMs), OFFEN, "zugestellt gilt die Zustellfrist nicht mehr");
  const result = await endetGenauNach(rueckfrage, STAGES.ackDeadlineMs);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_ACKED);
});

test("P2-3: quittiert, keine Antwort - Abbruch erst genau an der Gesamtfrist", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t, { quittierenNachMs: FRUEH_MARKIERT_MS }));
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  assert.equal(await rueckfrage.standNach(STAGES.ackDeadlineMs), OFFEN, "quittiert gilt die Quittungsfrist nicht mehr");
  const result = await endetGenauNach(rueckfrage, STAGES.answerDeadlineMs);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.TIMEOUT);
});

test("P2-4: quittiert und beantwortet - unveraendert ausgeliefert", async (t) => {
  const doppel = storeDouble(t, { quittierenNachMs: FRUEH_MARKIERT_MS, antwortNachMs: ANTWORT_NACH_QUITTUNGSFRIST_MS });
  const rueckfrage = await rueckfrageStellen(doppel);
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  const result = await endetGenauNach(rueckfrage, ANTWORT_NACH_QUITTUNGSFRIST_MS);
  assert.equal(result.kind, CONSULT_RESULT.ANSWERED);
  assert.deepEqual(result.facts, ["Donnerstag ab 15 Uhr passt."]);
  assert.equal(doppel.aufrufe.length, 0, "kein Abbruch bei einer ausgelieferten Antwort");
});

test("P2-5: Antwort OHNE Quittung innerhalb der Frist wird ausgeliefert (E-3)", async (t) => {
  const rueckfrage = await rueckfrageStellen(
    storeDouble(t, { zustellenNachMs: FRUEH_MARKIERT_MS, antwortNachMs: ANTWORT_VOR_QUITTUNGSFRIST_MS }),
  );
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  const result = await endetGenauNach(rueckfrage, ANTWORT_VOR_QUITTUNGSFRIST_MS);
  assert.equal(result.kind, CONSULT_RESULT.ANSWERED);
});

test("P2-6: keine Stufe haelt laenger als die Gesamtfrist (I-7)", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t, { quittierenNachMs: FRUEH_MARKIERT_MS }));
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  assert.equal(await rueckfrage.standNach(STAGES.answerDeadlineMs), BEENDET, "an der Gesamtfrist ist Schluss");
  const result = await rueckfrage.ergebnis;
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.TIMEOUT);
});

test("P2-7: der Grund steht am Datensatz, nicht nur in der Antwort", async (t) => {
  const doppel = storeDouble(t);
  const rueckfrage = await rueckfrageStellen(doppel);
  assert.equal(await rueckfrage.standNach(STAGES.deliveryDeadlineMs), BEENDET);
  assert.equal(doppel.aufrufe.length, 1);
  assert.equal(doppel.aufrufe[0].reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  const call = doppel.store.getCall(CALL_ID);
  assert.equal(call.consults[0].timeoutReason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
});

test("P2-8: PII-Riegel - die Frage steht in keiner Logzeile", async (t) => {
  const marker = "GEHEIME-MARKER-KETTE-9f3a";
  const zeilen = [];
  const original = console.log;
  console.log = (...args) => zeilen.push(args.join(" "));
  try {
    const rueckfrage = await rueckfrageStellen(storeDouble(t), { question: `${marker} - darf ich zusagen?` });
    assert.equal(await rueckfrage.standNach(STAGES.deliveryDeadlineMs), BEENDET);
  } finally {
    console.log = original;
  }
  assert.ok(zeilen.length > 0, "es wurde ueberhaupt geloggt");
  for (const zeile of zeilen) assert.ok(!zeile.includes(marker), `Marker in Logzeile: ${zeile}`);
});

test("P2-9: Drain loest sofort auf, unabhaengig von der Stufe", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t), { isDraining: () => true });
  assert.equal(rueckfrage.standSofort, BEENDET, "der Drain loest aus, ohne dass Zeit vergeht");
  const result = await rueckfrage.ergebnis;
  assert.equal(result.reason, "drain");
});

test("P2-10: ackConsult quittiert nur eine OFFENE Rueckfrage", () => {
  const state = { calls: [] };
  seedActiveCall(state);
  ops.emitConsult(state, CALL_ID, [QUESTION]);

  const erst = ops.ackConsult(state, CALL_ID, { eventId: CONSULT_ID });
  assert.equal(erst.outcome, CONSULT_ANSWER.ACCEPTED);
  assert.equal(erst.changed, true);
  const nachErst = ops.getCall(state, CALL_ID).consults[0];
  assert.ok(nachErst.ackedAt, "ackedAt gesetzt");

  const zweit = ops.ackConsult(state, CALL_ID, { eventId: CONSULT_ID });
  assert.equal(zweit.outcome, CONSULT_ANSWER.ACCEPTED);
  assert.equal(zweit.changed, false, "idempotent - kein zweiter Schreibvorgang");

  const stateTimedOut = { calls: [] };
  seedActiveCall(stateTimedOut);
  ops.emitConsult(stateTimedOut, CALL_ID, [QUESTION]);
  const timedOutConsult = ops.getCall(stateTimedOut, CALL_ID).consults[0];
  timedOutConsult.status = CONSULT_STATUS.TIMED_OUT;
  const timedOutErgebnis = ops.ackConsult(stateTimedOut, CALL_ID, { eventId: CONSULT_ID });
  assert.equal(timedOutErgebnis.outcome, CONSULT_ANSWER.ALREADY_ANSWERED);

  const unbekannt = ops.ackConsult(state, CALL_ID, { eventId: "c99" });
  assert.equal(unbekannt.outcome, CONSULT_ANSWER.UNKNOWN_EVENT);

  const stateBeendet = { calls: [] };
  seedActiveCall(stateBeendet);
  ops.emitConsult(stateBeendet, CALL_ID, [QUESTION]);
  ops.getCall(stateBeendet, CALL_ID).status = "ended";
  const beendetErgebnis = ops.ackConsult(stateBeendet, CALL_ID, { eventId: CONSULT_ID });
  assert.equal(beendetErgebnis.outcome, CONSULT_ANSWER.CALL_ENDED);
});

test("P2-11: markConsultAskDelivered haelt den ERSTEN Zeitpunkt", () => {
  const state = { calls: [] };
  seedActiveCall(state);
  ops.emitConsult(state, CALL_ID, [QUESTION]);

  const erst = ops.markConsultAskDelivered(state, CALL_ID, CONSULT_ID);
  assert.equal(erst.changed, true);
  const consult = ops.getCall(state, CALL_ID).consults[0];
  const ersterZeitpunkt = consult.askDeliveredAt;
  assert.ok(ersterZeitpunkt);

  const zweit = ops.markConsultAskDelivered(state, CALL_ID, CONSULT_ID);
  assert.equal(zweit.changed, false, "der zweite Aufruf aendert askDeliveredAt nicht");
  assert.equal(consult.askDeliveredAt, ersterZeitpunkt);

  assert.equal(consult.deliveredAt, undefined);
});

const P2_STAGE_MS = STAGES.deliveryDeadlineMs;
const ALT_ALIVE_AGE_MS = 150;
const JUNG_ALIVE_AGE_MS = 50;
const EXPIRED_AGE_MS = 250;

test("P2-12: bei zwei offenen In-Call-Consults schliesst timeOutStagedConsult GENAU den per consultId benannten, nicht den ersten im Array", () => {
  const state = { calls: [] };
  seedActiveCall(state);
  const call = ops.getCall(state, CALL_ID);
  const now = jetztMs();
  call.consults.push({
    id: "c0",
    seq: 0,
    questions: ["Frage A"],
    status: CONSULT_STATUS.OPEN,
    askedAt: new Date(now - ALT_ALIVE_AGE_MS).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  });
  call.consults.push({
    id: "c1",
    seq: 1,
    questions: ["Frage B"],
    status: CONSULT_STATUS.OPEN,
    askedAt: new Date(now - EXPIRED_AGE_MS).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  });

  const ergebnis = ops.timeOutStagedConsult(state, CALL_ID, {
    consultId: "c1",
    reason: CONSULT_TIMEOUT_REASON.NOT_DELIVERED,
    nowMs: now,
    stageMs: P2_STAGE_MS,
  });

  const c0 = ops.getCall(state, CALL_ID).consults.find((entry) => entry.id === "c0");
  const c1 = ops.getCall(state, CALL_ID).consults.find((entry) => entry.id === "c1");

  assert.equal(ergebnis.changed, true);
  assert.equal(c1.status, CONSULT_STATUS.TIMED_OUT, "der benannte Consult c1 schliesst");
  assert.equal(c1.timeoutReason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  assert.equal(c0.status, CONSULT_STATUS.OPEN, "der NICHT benannte Consult c0 bleibt offen");
  assert.equal(c0.held, undefined, "c0 bleibt UNVERAENDERT - kein Seiteneffekt auf dem falschen Datensatz");
});

test("P2-13: dieselbe Lage umgekehrt im Array - der juengere steht an Array-Position 0, das Ziel (aelterer) trotzdem korrekt getroffen", () => {
  const state = { calls: [] };
  seedActiveCall(state);
  const call = ops.getCall(state, CALL_ID);
  const now = jetztMs();
  call.consults.push({
    id: "c1",
    seq: 1,
    questions: ["Frage B"],
    status: CONSULT_STATUS.OPEN,
    askedAt: new Date(now - JUNG_ALIVE_AGE_MS).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  });
  call.consults.push({
    id: "c0",
    seq: 0,
    questions: ["Frage A"],
    status: CONSULT_STATUS.OPEN,
    askedAt: new Date(now - EXPIRED_AGE_MS).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  });

  const ergebnis = ops.timeOutStagedConsult(state, CALL_ID, {
    consultId: "c0",
    reason: CONSULT_TIMEOUT_REASON.NOT_DELIVERED,
    nowMs: now,
    stageMs: P2_STAGE_MS,
  });

  const c0 = ops.getCall(state, CALL_ID).consults.find((entry) => entry.id === "c0");
  const c1 = ops.getCall(state, CALL_ID).consults.find((entry) => entry.id === "c1");

  assert.equal(ergebnis.changed, true);
  assert.equal(c0.status, CONSULT_STATUS.TIMED_OUT, "das benannte Ziel c0 schliesst, trotz Array-Position 1");
  assert.equal(c0.timeoutReason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  assert.equal(c1.status, CONSULT_STATUS.OPEN, "c1 bleibt offen, obwohl es an Array-Position 0 steht");
  assert.equal(c1.held, undefined);
});

const ALT_GEFRAGT = "2026-01-01T00:00:01.000Z";
const MITTEL_ALTER_MS = 100;

async function drainMitAlterRueckfrage(t) {
  const doppel = storeDouble(t);
  const [anruf] = doppel.state.calls;
  anruf.consults.push({ id: "alt", status: CONSULT_STATUS.OPEN, askedAt: ALT_GEFRAGT });
  const mittelGefragt = new Date(jetztMs() - MITTEL_ALTER_MS).toISOString();
  anruf.consults.push({ id: "mittel", status: CONSULT_STATUS.OPEN, askedAt: mittelGefragt });
  const rueckfrage = await rueckfrageStellen(doppel, { isDraining: () => true });
  assert.equal(rueckfrage.standSofort, BEENDET);
  return anruf.consults;
}

test("P2-11: Drain laesst jede offene Rueckfrage des Anrufs verfallen, auch eine aeltere", async (t) => {
  const consults = await drainMitAlterRueckfrage(t);
  assert.deepEqual(
    consults.map((eintrag) => eintrag.status),
    [CONSULT_STATUS.EXPIRED, CONSULT_STATUS.EXPIRED, CONSULT_STATUS.EXPIRED],
  );
});

test("P2-13: die Betreiberzeile der gestellten Rueckfrage nennt Anruf, Rueckfrage und die drei Fristen", async (t) => {
  const doppel = storeDouble(t, { zustellenNachMs: FRUEH_MARKIERT_MS, antwortNachMs: ANTWORT_VOR_QUITTUNGSFRIST_MS });
  const zeilen = [];
  t.mock.method(console, "log", (...teile) => zeilen.push(teile.join(" ")));
  const rueckfrage = await rueckfrageStellen(doppel);
  await rueckfrage.standNach(FRUEH_MARKIERT_MS);
  assert.equal(await rueckfrage.standNach(ANTWORT_VOR_QUITTUNGSFRIST_MS), BEENDET);
  assert.deepEqual(zeilen, [
    `[consult-raised] gestellt call=${CALL_ID} event=${CONSULT_ID} zustellung_ms=60 quittung_ms=120 antwort_ms=240`,
  ]);
});

for (const [fall, beenden] of [
  ["endet", (calls) => calls.forEach((call) => Object.assign(call, { status: "ended" }))],
  ["verschwindet", (calls) => calls.splice(0)],
]) {
  test(`P2-14: ${fall} der Anruf waehrend des Wartens, endet das Warten sofort mit anruf_beendet`, async (t) => {
    const doppel = storeDouble(t);
    const { state, store } = doppel;
    const emit = store.emitConsult;
    store.emitConsult = (callId, questions) => {
      const call = emit(callId, questions);
      beenden(state.calls);
      return call;
    };
    const rueckfrage = await rueckfrageStellen(doppel);
    assert.equal(rueckfrage.standSofort, BEENDET, "das Warten endet, ohne dass Zeit vergeht");
    const result = await rueckfrage.ergebnis;
    assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
    assert.equal(result.reason, "anruf_beendet");
  });
}

test("P2-15: eine schon gesetzte Zustellzeit wird nicht noch einmal aus dem Speicher gelesen", async (t) => {
  const doppel = storeDouble(t);
  const { store } = doppel;
  const gelesen = [];
  store.zustellzeitGelesen = async (...args) => {
    gelesen.push(args);
    return null;
  };
  const emit = store.emitConsult;
  store.emitConsult = (callId, questions) => {
    const call = emit(callId, questions);
    call.consults.at(-1).askDeliveredAt = jetztDatum().toISOString();
    return call;
  };
  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetGenauNach(rueckfrage, STAGES.ackDeadlineMs);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_ACKED);
  assert.deepEqual(gelesen, []);
});

test("P2-16: ohne Rueckfrageliste im Anruf endet der Halt mit consult_verschwunden", async (t) => {
  const doppel = storeDouble(t);
  const { store, runden } = doppel;
  let abrufe = 0;
  const call = store.getCall(CALL_ID);
  store.getCall = () => {
    runden.melden();
    abrufe += 1;
    return abrufe === 1 ? call : { id: CALL_ID, status: "active", consults: undefined };
  };
  store.emitConsult = () => ({ consults: [{ status: CONSULT_STATUS.OPEN }] });
  const rueckfrage = await rueckfrageStellen(doppel);
  assert.equal(rueckfrage.standSofort, BEENDET, "der Halt endet, ohne dass Zeit vergeht");
  const result = await rueckfrage.ergebnis;
  assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
  assert.equal(result.reason, "consult_verschwunden");
});

test("6759 K6: lehnt die Datenbank das Schreiben des Fristablaufs ab, endet der Halt trotzdem mit not_delivered und das Protokoll nennt den Schritt und den Fehlertext", async (t) => {
  const FEHLERTEXT_DER_DATENBANK = "rueckfrage gesperrt 6759";
  const fehlerzeilen = [];
  t.mock.method(console, "error", (...teile) => fehlerzeilen.push(teile.join(" ")));
  const doppel = storeDouble(t);
  const { store, aufrufe } = doppel;
  store.timeOutStagedConsult = async (callId, input) => {
    aufrufe.push({ consultId: input.consultId, reason: input.reason, stageMs: input.stageMs });
    throw new Error(FEHLERTEXT_DER_DATENBANK);
  };

  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetGenauNach(rueckfrage, STAGES.deliveryDeadlineMs).catch((fehler) => ({ fehler: String(fehler) }));

  assert.equal(result.kind, CONSULT_RESULT.TIMEOUT, "ein abgelehntes Schreiben des Fristablaufs beendet den Halt trotzdem");
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  assert.equal(aufrufe.length, 1, "der Fristablauf wird genau einmal geschrieben");
  const zeile = fehlerzeilen.find((text) => text.includes(FEHLERTEXT_DER_DATENBANK));
  assert.ok(zeile, `das Protokoll nennt den Fehlertext der Datenbank: ${fehlerzeilen.join(" | ")}`);
  assert.match(zeile, /Ablauf der Rueckfrage schreiben fehlgeschlagen/, "die Protokollzeile nennt den Schritt");
});
