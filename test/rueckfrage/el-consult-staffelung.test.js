import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSULT_RESULT, makeAnrufAenderungen, makeConsultRaised } from "../../src/consult/eingang.ts";
import { CONSULT_STATUS, CONSULT_TIMEOUT_REASON, CONSULT_ANSWER } from "../../src/begriffe/rueckfrage.ts";
import * as ops from "../../src/store/state-ops.js";
import { jetztDatum, jetztMs, loescheWecker, stelleWecker } from "../../src/utils/zeitquelle.ts";
import { BEENDET, OFFEN, gestellteZeit } from "./warten-mit-stehender-uhr.js";

const STAGES = Object.freeze({ deliveryDeadlineMs: 60, ackDeadlineMs: 120, answerDeadlineMs: 240 });
const TICK_MS = 1;
const LETZTE_MILLISEKUNDE = 1;
const ZWEI_TAKTE_MS = 2 * TICK_MS;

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
  const zeit = gestellteZeit(t);
  const state = { calls: [] };
  seedActiveCall(state);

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
    leseCall: async (callId) => structuredClone(ops.getCall(state, callId)),
    anrufStaende: async (ids) => state.calls.filter(({ id }) => ids.includes(id)).map((call) => ({ id: call.id, stand: JSON.stringify(call) })),
    emitConsult: (callId, questions) => structuredClone(ops.emitConsult(state, callId, questions).call),
    timeOutStagedConsult: (callId, input) => ops.timeOutStagedConsult(state, callId, input),
  };
  return { state, store, zeit };
}

async function rueckfrageStellen({ store, zeit }, { question = QUESTION, isDraining } = {}) {
  const aenderungen = makeAnrufAenderungen({ liesStaende: store.anrufStaende, tickMs: TICK_MS });
  const onConsultRaised = makeConsultRaised({ store, aenderungen, isDraining, stages: STAGES, tickMs: TICK_MS });
  const ergebnis = onConsultRaised({ callId: CALL_ID, question });
  let vergangenMs = 0;
  const standSofort = await zeit.stand(ergebnis);
  return {
    ergebnis,
    standSofort,
    async standNach(ms) {
      await zeit.vergehen(ms - vergangenMs);
      vergangenMs = ms;
      return zeit.stand(ergebnis);
    },
  };
}

async function endetGenauNach(rueckfrage, ms) {
  assert.equal(await rueckfrage.standNach(ms - LETZTE_MILLISEKUNDE), OFFEN, `eine Millisekunde vor ${ms} ms wartet die Rueckfrage noch`);
  assert.equal(await rueckfrage.standNach(ms), BEENDET, `nach ${ms} ms endet das Warten`);
  return rueckfrage.ergebnis;
}

async function endetHoechstensZweiTakteNach(rueckfrage, ms) {
  assert.equal(await rueckfrage.standNach(ms - LETZTE_MILLISEKUNDE), OFFEN, `eine Millisekunde vor ${ms} ms wartet die Rueckfrage noch`);
  assert.equal(await rueckfrage.standNach(ms + ZWEI_TAKTE_MS), BEENDET, `zwei Takte nach ${ms} ms ist das Warten beendet`);
  return rueckfrage.ergebnis;
}

test("P2-1: ohne pollenden Client endet der Halt genau an der Zustellfrist, und der Grund steht an der Rueckfrage", async (t) => {
  const doppel = storeDouble(t);
  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetGenauNach(rueckfrage, STAGES.deliveryDeadlineMs);
  assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
  const { consults: [gespeichert] } = await doppel.store.leseCall(CALL_ID);
  assert.equal(gespeichert.status, CONSULT_STATUS.TIMED_OUT);
  assert.equal(gespeichert.timeoutReason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
});

test("P2-2: zugestellt, nicht quittiert - Abbruch genau an der Quittungsfrist", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t, { zustellenNachMs: FRUEH_MARKIERT_MS }));
  assert.equal(await rueckfrage.standNach(STAGES.deliveryDeadlineMs), OFFEN, "zugestellt gilt die Zustellfrist nicht mehr");
  const result = await endetGenauNach(rueckfrage, STAGES.ackDeadlineMs);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_ACKED);
});

test("P2-3: quittiert, keine Antwort - Abbruch erst genau an der Gesamtfrist", async (t) => {
  const rueckfrage = await rueckfrageStellen(storeDouble(t, { quittierenNachMs: FRUEH_MARKIERT_MS }));
  assert.equal(await rueckfrage.standNach(STAGES.ackDeadlineMs), OFFEN, "quittiert gilt die Quittungsfrist nicht mehr");
  const result = await endetGenauNach(rueckfrage, STAGES.answerDeadlineMs);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.TIMEOUT);
});

test("P2-4: quittiert und beantwortet - unveraendert ausgeliefert", async (t) => {
  const doppel = storeDouble(t, { quittierenNachMs: FRUEH_MARKIERT_MS, antwortNachMs: ANTWORT_NACH_QUITTUNGSFRIST_MS });
  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetHoechstensZweiTakteNach(rueckfrage, ANTWORT_NACH_QUITTUNGSFRIST_MS);
  assert.equal(result.kind, CONSULT_RESULT.ANSWERED);
  assert.deepEqual(result.facts, ["Donnerstag ab 15 Uhr passt."]);
  const { consults: [gespeichert] } = await doppel.store.leseCall(CALL_ID);
  assert.equal(gespeichert.status, CONSULT_STATUS.ANSWERED);
});

test("P2-5: Antwort OHNE Quittung innerhalb der Frist wird ausgeliefert (E-3)", async (t) => {
  const rueckfrage = await rueckfrageStellen(
    storeDouble(t, { zustellenNachMs: FRUEH_MARKIERT_MS, antwortNachMs: ANTWORT_VOR_QUITTUNGSFRIST_MS }),
  );
  const result = await endetHoechstensZweiTakteNach(rueckfrage, ANTWORT_VOR_QUITTUNGSFRIST_MS);
  assert.equal(result.kind, CONSULT_RESULT.ANSWERED);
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

for (const { fall, eventId, davor, erwartet } of [
  { fall: "eine offene Rueckfrage nimmt die Quittung an", eventId: CONSULT_ID, davor: () => {}, erwartet: { outcome: CONSULT_ANSWER.ACCEPTED, changed: true } },
  {
    fall: "eine zweite Quittung gilt als angenommen und aendert nichts",
    eventId: CONSULT_ID,
    davor: (state) => ops.ackConsult(state, CALL_ID, { eventId: CONSULT_ID }),
    erwartet: { outcome: CONSULT_ANSWER.ACCEPTED, changed: false },
  },
  {
    fall: "eine abgelaufene Rueckfrage nimmt keine Quittung mehr an",
    eventId: CONSULT_ID,
    davor: (state) => Object.assign(ops.getCall(state, CALL_ID).consults[0], { status: CONSULT_STATUS.TIMED_OUT }),
    erwartet: { outcome: CONSULT_ANSWER.ALREADY_ANSWERED, changed: false },
  },
  { fall: "eine unbekannte Rueckfrage wird als unbekannt gemeldet", eventId: "c99", davor: () => {}, erwartet: { outcome: CONSULT_ANSWER.UNKNOWN_EVENT, changed: false } },
  {
    fall: "nach dem Ende des Anrufs wird das Ende gemeldet",
    eventId: CONSULT_ID,
    davor: (state) => Object.assign(ops.getCall(state, CALL_ID), { status: "ended" }),
    erwartet: { outcome: CONSULT_ANSWER.CALL_ENDED, changed: false },
  },
])
  test(`P2-10: ${fall}`, () => {
    const state = { calls: [] };
    seedActiveCall(state);
    ops.emitConsult(state, CALL_ID, [QUESTION]);
    davor(state);
    const { outcome, changed } = ops.ackConsult(state, CALL_ID, { eventId });
    assert.deepEqual({ outcome, changed }, erwartet);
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

for (const { fall, waehrenddessen, grund } of [
  { fall: "endet der Anruf", waehrenddessen: (calls) => Object.assign(calls[0], { status: "ended" }), grund: "anruf_beendet" },
  { fall: "verschwindet der Anruf", waehrenddessen: (calls) => calls.splice(0), grund: "anruf_beendet" },
  { fall: "verschwindet die Rueckfrage", waehrenddessen: (calls) => Object.assign(calls[0], { consults: undefined }), grund: "consult_verschwunden" },
]) {
  test(`P2-14: ${fall} waehrend des Wartens, endet das Warten sofort mit ${grund}`, async (t) => {
    const doppel = storeDouble(t);
    const { state, store } = doppel;
    const emit = store.emitConsult;
    store.emitConsult = (callId, questions) => {
      const call = emit(callId, questions);
      waehrenddessen(state.calls);
      return call;
    };
    const rueckfrage = await rueckfrageStellen(doppel);
    assert.equal(rueckfrage.standSofort, BEENDET, "das Warten endet, ohne dass Zeit vergeht");
    const result = await rueckfrage.ergebnis;
    assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
    assert.equal(result.reason, grund);
  });
}

test("6759 K6: lehnt die Datenbank das Schreiben des Fristablaufs ab, endet der Halt trotzdem mit not_delivered", async (t) => {
  const doppel = storeDouble(t);
  let abgelehnt = false;
  doppel.store.timeOutStagedConsult = async () => {
    abgelehnt = true;
    throw new Error("rueckfrage gesperrt 6759");
  };
  const rueckfrage = await rueckfrageStellen(doppel);
  const result = await endetGenauNach(rueckfrage, STAGES.deliveryDeadlineMs);
  assert.ok(abgelehnt, "die Datenbank hat das Schreiben abgelehnt");
  assert.equal(result.kind, CONSULT_RESULT.TIMEOUT);
  assert.equal(result.reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
});
