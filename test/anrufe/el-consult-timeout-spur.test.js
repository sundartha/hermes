import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { EventEmitter, once } from "node:events";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BEENDET, gestellteZeit } from "../rueckfrage/warten-mit-stehender-uhr.js";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.IN_CALL_CONSULT_ENABLED = "true";

const { makeElevenLabsWebhookRoutes } = await import("../../src/anrufe/routen/webhooks-elevenlabs.ts");
const { CONSULT_RESULT, makeAnrufAenderungen, makeConsultRaised } = await import("../../src/consult/eingang.ts");
const { makeDurableAudit } = await import("../../src/store/eingang.js");
const ops = await import("../../src/store/state-ops.js");
const { CONSULT_TIMEOUT_REASON } = await import("../../src/begriffe/rueckfrage.ts");
const { config } = await import("../../src/config.ts");
const { jetztDatum, jetztMs, loescheWecker, stelleWecker } = await import("../../src/utils/zeitquelle.ts");

const STAGES = Object.freeze({ deliveryDeadlineMs: 60, ackDeadlineMs: 120, answerDeadlineMs: 240 });
const TICK_MS = 10;
const ZWEI_TAKTE_MS = 2 * TICK_MS;
const FRUEH_MARKIERT_MS = 20;
const SPAETER_QUITTIERT_MS = 90;
const ANTWORT_NACH_QUITTUNG_MS = 170;

const TENANT_ID = "tenant_spur";
const CALL_ID_PREFIX = "call_spur_";
const CONVERSATION_ID_PREFIX = "conv_spur_";
const CONSULT_ID = "c0";
const TOOL_TOKEN = "spur-tool-token-testgeheim";
const MARKER = "GEHEIME-MARKER-KETTE-7b2c";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const FELD_JE_SCHLUESSEL = { streamToken: "streamToken", konversation: "elevenlabsConversationId" };

config.voice.elevenLabsToolToken = TOOL_TOKEN;

let callSeq = 0;
function nextIds() {
  callSeq += 1;
  return { callId: `${CALL_ID_PREFIX}${callSeq}`, conversationId: `${CONVERSATION_ID_PREFIX}${callSeq}` };
}

function storeDouble(t, { callId, conversationId, zustellenNachMs = null, quittierenNachMs = null, antwortNachMs = null }) {
  const zeit = gestellteZeit(t);
  const state = { calls: [] };
  state.calls.push({
    id: callId,
    tenantId: TENANT_ID,
    direction: "outbound",
    status: "active",
    elevenlabsConversationId: conversationId,
    consults: [],
    context: { key_facts: [] },
    answeredAt: new Date(0).toISOString(),
  });

  function consult() {
    const call = ops.getCall(state, callId);
    return call.consults.find((eintrag) => eintrag.id === CONSULT_ID);
  }

  function nach(ms, ereignis) {
    if (ms === null) return;
    const wecker = stelleWecker(ereignis, ms);
    t.after(() => loescheWecker(wecker));
  }

  function stufenMarkerStarten() {
    nach(zustellenNachMs, () => {
      consult().askDeliveredAt = jetztDatum().toISOString();
    });
    nach(quittierenNachMs, () => {
      const eintrag = consult();
      eintrag.askDeliveredAt ||= jetztDatum().toISOString();
      eintrag.ackedAt = jetztDatum().toISOString();
    });
    nach(antwortNachMs, () => {
      ops.answerConsult(state, callId, {
        eventId: CONSULT_ID,
        facts: ["Donnerstag ab 15 Uhr passt."],
        nowMs: jetztMs(),
        openMs: 999_999,
      });
    });
  }

  const store = {
    load: () => state,
    aktiveAnrufeMitSchluessel: async (schluessel, wert) =>
      store.load().calls.filter((call) => call.status === "active" && call[FELD_JE_SCHLUESSEL[schluessel]] === wert),
    attachActiveCall: async (id) => store.load().calls.find((call) => call.id === id && call.status === "active") ?? null,
    getCall: (id) => ops.getCall(state, id),
    anrufStaende: async (ids) => state.calls.filter(({ id }) => ids.includes(id)).map((call) => ({ id: call.id, stand: JSON.stringify(call) })),
    emitConsult: (id, questions) => {
      const call = ops.emitConsult(state, id, questions).call;
      stufenMarkerStarten();
      return call;
    },
    timeOutStagedConsult: (id, input) => ops.timeOutStagedConsult(state, id, input),
    takeOpeningAnswerOrWait: (id) => ops.takeOpeningAnswerOrWait(state, id),
    resolveProfile: () => ({ allowConsult: true }),
    activeCallsForSql: async () => [],
    liveBudgetExceeded: () => false,
  };
  return { store, zeit };
}

function auditSpy({ wirft = false } = {}) {
  const eintraege = [];
  const sink = {
    record: (row) => {
      if (wirft) throw new Error("sink-defekt");
      eintraege.push(row);
      return Promise.resolve();
    },
  };
  const auditStoreRef = { current: sink };
  const auditFor = (tenantId) =>
    makeDurableAudit({ audit: () => {}, auditStoreRef, tenantId });
  return { eintraege, auditFor };
}

async function startRoute({ store, auditFor }) {
  const aenderungen = makeAnrufAenderungen({ liesStaende: store.anrufStaende, tickMs: TICK_MS });
  const onConsultRaised = makeConsultRaised({ store, aenderungen, stages: STAGES, tickMs: TICK_MS });
  const rueckfragen = new EventEmitter();
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsWebhookRoutes({
      store,
      config,
      onConsultRaised: (eingabe) => {
        const ergebnis = onConsultRaised(eingabe);
        rueckfragen.emit("gestellt", ergebnis);
        return ergebnis;
      },
      auditFor,
    }),
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    rueckfragen,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function post(url, body) {
  return abrufMitFrist(`${url}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
    body: JSON.stringify(body),
  });
}

async function frageUndWarte({ url, rueckfragen, zeit }, { conversationId, question = "Frage?" }, ms) {
  const gestellt = once(rueckfragen, "gestellt");
  const antwort = post(url, { conversation_id: conversationId, question });
  antwort.catch(() => undefined);
  const [ergebnis] = await gestellt;
  await zeit.vergehen(ms);
  assert.equal(await zeit.stand(ergebnis), BEENDET, `nach ${ms} ms wartet die Rueckfrage nicht mehr`);
  return antwort;
}

function detailFieldsOf(entry) {
  return Object.fromEntries(
    entry.detail.split(" ").map((feld) => {
      const [key, ...rest] = feld.split("=");
      return [key, rest.join("=")];
    }),
  );
}

test("P3-1: Stufe 0 (nicht zugestellt) - genau ein Eintrag mit tenantId, grund=not_delivered, kein zugestellt_nach_ms", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, { callId, conversationId });
  const { eintraege, auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, STAGES.deliveryDeadlineMs);
    assert.ok(res.ok);

    assert.equal(eintraege.length, 1, "genau ein durabler Eintrag");
    const [entry] = eintraege;
    assert.equal(entry.action, "consult_timeout");
    assert.equal(entry.tenantId, TENANT_ID);
    const felder = detailFieldsOf(entry);
    assert.equal(felder.call, callId);
    assert.equal(felder.consult, CONSULT_ID);
    assert.equal(felder.grund, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
    assert.equal(felder.halt_ms, "60");
    assert.equal(felder.zugestellt_nach_ms, undefined, "Stufe 0 nie erreicht -> Schluessel fehlt");
    assert.equal(felder.quittiert_nach_ms, undefined);
  } finally {
    await route.close();
  }
});

test("P3-2: Stufe 1 (zugestellt, nicht quittiert) - grund=not_acked, zugestellt_nach_ms=20, quittiert_nach_ms fehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, { callId, conversationId, zustellenNachMs: FRUEH_MARKIERT_MS });
  const { eintraege, auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, STAGES.ackDeadlineMs);
    assert.ok(res.ok);

    assert.equal(eintraege.length, 1);
    const felder = detailFieldsOf(eintraege[0]);
    assert.equal(felder.grund, CONSULT_TIMEOUT_REASON.NOT_ACKED);
    assert.equal(felder.halt_ms, "120");
    assert.equal(felder.zugestellt_nach_ms, "20");
    assert.equal(felder.quittiert_nach_ms, undefined);
  } finally {
    await route.close();
  }
});

test("P3-3: Stufe 2 (quittiert, keine Antwort) - grund=timeout, zugestellt nach 20 ms, quittiert 70 ms spaeter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, {
    callId,
    conversationId,
    zustellenNachMs: FRUEH_MARKIERT_MS,
    quittierenNachMs: SPAETER_QUITTIERT_MS,
  });
  const { eintraege, auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, STAGES.answerDeadlineMs);
    assert.ok(res.ok);

    assert.equal(eintraege.length, 1);
    const felder = detailFieldsOf(eintraege[0]);
    assert.equal(felder.grund, CONSULT_TIMEOUT_REASON.TIMEOUT);
    assert.equal(felder.halt_ms, "240");
    assert.equal(felder.zugestellt_nach_ms, "20");
    assert.equal(felder.quittiert_nach_ms, "70", "gezaehlt ab der Zustellung bei 20 ms");
  } finally {
    await route.close();
  }
});

test("P3-4: beantwortete Rueckfrage - kein Eintrag (E-2)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, {
    callId,
    conversationId,
    quittierenNachMs: FRUEH_MARKIERT_MS,
    antwortNachMs: ANTWORT_NACH_QUITTUNG_MS,
  });
  const { eintraege, auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, ANTWORT_NACH_QUITTUNG_MS + ZWEI_TAKTE_MS);
    const body = await res.json();

    assert.equal(body.status, CONSULT_RESULT.ANSWERED);
    assert.equal(eintraege.length, 0, "eine beantwortete Rueckfrage hinterlaesst keine Spur");
  } finally {
    await route.close();
  }
});

test("P3-5: die Spur ist inhaltsfrei - der Fragetext steht in keinem Detail und in keiner Konsolenzeile (I-2)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, { callId, conversationId });
  const { eintraege, auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });

  const originalLog = console.log;
  const originalError = console.error;
  const konsole = [];
  console.log = (...args) => konsole.push(args.join(" "));
  console.error = (...args) => konsole.push(args.join(" "));
  try {
    const question = `Soll ich zurueckrufen? ${MARKER}`;
    const res = await frageUndWarte({ ...route, zeit }, { conversationId, question }, STAGES.deliveryDeadlineMs);
    assert.ok(res.ok);

    const persistedCall = store.getCall(callId);
    const persistedConsult = persistedCall.consults.find((eintrag) => eintrag.id === CONSULT_ID);
    assert.ok(
      persistedConsult && persistedConsult.questions.some((frage) => frage.includes(MARKER)),
      "Positiv-Kontrolle: der Marker muss am Consult-Datensatz stehen",
    );

    assert.equal(eintraege.length, 1);
    assert.ok(
      !eintraege[0].detail.includes(MARKER),
      `Marker im durablen Detail: ${eintraege[0].detail}`,
    );
    const konsolenText = konsole.join("\n");
    assert.ok(!konsolenText.includes(MARKER), `Marker in der Konsole:\n${konsolenText}`);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    await route.close();
  }
});

test("P3-6: Sink wirft synchron - HTTP bleibt der Timeout-Antwort, kein 500, genau eine Fehlerzeile (I-3)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, { callId, conversationId });
  const { auditFor } = auditSpy({ wirft: true });
  const route = await startRoute({ store, auditFor });

  const originalError = console.error;
  const fehlerzeilen = [];
  console.error = (...args) => fehlerzeilen.push(args.join(" "));
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, STAGES.deliveryDeadlineMs);

    assert.equal(res.status, HTTP_OK, "kein 500 durch einen Sink-Wurf");
    const body = await res.json();
    assert.equal(body.status, CONSULT_RESULT.TIMEOUT);
    assert.equal(body.reason, CONSULT_TIMEOUT_REASON.NOT_DELIVERED);
    assert.ok(typeof body.answer === "string" && body.answer.length > 0);

    const treffer = fehlerzeilen.filter((zeile) =>
      zeile.includes("[audit] durabler Eintrag fehlgeschlagen"),
    );
    assert.equal(treffer.length, 1, `genau eine Fehlerzeile erwartet, war:\n${fehlerzeilen.join("\n")}`);
  } finally {
    console.error = originalError;
    await route.close();
  }
});

test("P3-8: die Anbieter-Antwort traegt exakt status/reason/answer - die Spur verlaesst den Server nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, conversationId } = nextIds();
  const { store, zeit } = storeDouble(t, { callId, conversationId });
  const { auditFor } = auditSpy();
  const route = await startRoute({ store, auditFor });
  try {
    const res = await frageUndWarte({ ...route, zeit }, { conversationId }, STAGES.deliveryDeadlineMs);
    const body = await res.json();

    assert.deepEqual(Object.keys(body).sort(), ["answer", "reason", "status"]);
  } finally {
    await route.close();
  }
});
