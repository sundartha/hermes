import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";

import { voiceMinutesOf } from "../../src/billing/metering.ts";
import { answeredAnchorOutcome, makeElevenLabsOutbound } from "../../src/elevenlabs/outbound.js";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { terminateAndBillCall } from "../../src/telephony/call-termination.ts";
import { MS_PER_SECOND } from "../../src/utils/timer.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { CONVERSATION_FAILED_UNVERIFIED_ORIGINATION } from "../fixtures/elevenlabs-conversations.js";
import { storeOpsFacade, withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const CALL_LAUFZEIT_S = 5;
const KONSTRUIERTE_DAUER_S = 42;
const ERWARTETE_MINUTEN_BEI_42S = 1;
const ZOMBIE_LAUFZEIT_S = 700;

function seedActiveCall() {
  const state = ops.makeDefaultState();
  const call = ops.createCall(state, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    goal: "Termin vereinbaren",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  call.elevenlabsConversationId = CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.conversation_id;
  const anker = new Date(Date.now() - CALL_LAUFZEIT_S * MS_PER_SECOND).toISOString();
  call.startedAt = anker;
  call.answeredAt = anker;
  return { state, call, store: storeOpsFacade(state) };
}

function fristenTaktAttrappe() {
  const takt = { el: null, geplant: false };
  takt.setzeAbfrageFrist = async ({ callId }) => {
    if (takt.geplant) return;
    takt.geplant = true;
    setImmediate(() => {
      takt.geplant = false;
      void takt.el.abfrageDurchLauf(callId);
    });
  };
  return takt;
}

async function pollFixtureConversation(t, fixture) {
  const { call, store } = seedActiveCall();
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    terminateAndBillCall,
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung", "abrechnung");
    },
    finishCall: () => {},
  });
  await withFetch(
    async (_url, init) =>
      init.method === "GET" ? { ok: true, status: HTTP_OK, json: async () => fixture } : { ok: true, status: HTTP_OK },
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );
  return call;
}

test("gemessener 403-Fall (Dauer 0): KEIN Buchungsanker, 0 gebuchte Minuten - identisch zum Bestand, NUR das Label ist neu", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = await pollFixtureConversation(t, CONVERSATION_FAILED_UNVERIFIED_ORIGINATION);

  assert.equal(call.answeredAt, null, "kein Buchungsanker ohne Anbieter-Dauer");
  assert.equal(voiceMinutesOf(call), 0, "ohne Anker werden 0 Minuten gebucht - unveraendert");
  assert.equal(call.answeredUnclearReason, "provider_rejected_before_answer");
  assert.equal(call.failureReason, "not-placed:invite-403-D51");
});

test("Anbieterfehler bei 42 Sekunden gelaufener Dauer: der Anker BLEIBT, die Minuten bleiben, der Fehlergrund ist provider-error", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fixtureMit42s = {
    ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
    metadata: {
      ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata,
      call_duration_secs: KONSTRUIERTE_DAUER_S,
    },
  };
  const call = await pollFixtureConversation(t, fixtureMit42s);

  assert.notEqual(call.answeredAt, null, "eine brauchbare Anbieter-Dauer MUSS einen Anker setzen, auch bei metadata.error");
  const erwarteteAnkerMs = Date.parse(call.endedAt) - KONSTRUIERTE_DAUER_S * MS_PER_SECOND;
  assert.equal(Date.parse(call.answeredAt), erwarteteAnkerMs, "der Anker muss aus endedAt minus der Anbieter-Dauer gebildet sein");
  assert.equal(voiceMinutesOf(call), ERWARTETE_MINUTEN_BEI_42S, "42 Sekunden werden aufgerundet auf 1 Minute gebucht - unveraendert");
  assert.equal(call.failureReason, "provider-error", "ein nach der Annahme vom Anbieter mit failed beendeter ausgehender Anruf traegt den Fehlergrund provider-error");
  assert.equal(call.answeredUnclearReason, null, "kein unklarer Grund, wenn die Dauer brauchbar war");
});

test("laufendes Gespraech mit gesetztem Anbieterfehler: keepAnchor, Grund unveraendert", () => {
  const conversation = {
    status: "in-progress",
    metadata: { call_duration_secs: 0, error: CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata.error },
  };
  const anchor = answeredAnchorOutcome(new Date().toISOString(), conversation);

  assert.deepEqual(anchor, {
    answeredAtIso: null,
    unclearReason: "call_duration_secs_unknown_conversation_in_progress",
    keepExistingAnchor: true,
  });
});

test("echte Nicht-Rufannahme (Dauer 0, kein Anbieterfehler): byte-identisch zum Bestand", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fixtureOhneFehler = {
    ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
    metadata: { ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata, error: null },
  };
  const call = await pollFixtureConversation(t, fixtureOhneFehler);

  assert.equal(call.answeredAt, null);
  assert.equal(voiceMinutesOf(call), 0);
  assert.equal(call.answeredUnclearReason, "call_duration_secs_zero_not_answered");
  assert.equal(call.failureReason, "no-answer", "Dauer 0 ohne gesprochene Zeile heisst: niemand hat abgenommen");
  assert.notEqual(
    call.answeredUnclearReason,
    "provider_rejected_before_answer",
    "eine echte Nichtannahme und ein Anbieterfehler duerfen NIE dasselbe Label tragen",
  );
});

test("Poll-Obergrenze ueberschritten (Zombie-Anruf): failureReason = result-unknown:poll-timeout", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, store } = seedActiveCall();
  call.startedAt = new Date(Date.now() - ZOMBIE_LAUFZEIT_S * MS_PER_SECOND).toISOString();
  call.answeredAt = call.startedAt;
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    terminateAndBillCall,
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung", "abrechnung");
    },
    finishCall: () => {},
  });
  await withFetch(
    async () => {
      throw new Error("darf nicht aufgerufen werden: die Zeit-Obergrenze entscheidet vor dem Fetch");
    },
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );

  assert.equal(call.failureReason, "result-unknown:poll-timeout");
});

test("dauerhafter Abruf-Fehler (HTTP 404, 3x in Folge): failureReason traegt den Anbieter-Status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, store } = seedActiveCall();
  const takt = fristenTaktAttrappe();
  store.setzeAbfrageFrist = takt.setzeAbfrageFrist;
  let billed = false;
  const abrechnung = new EventEmitter();
  takt.el = makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    terminateAndBillCall,
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung", "abrechnung");
    },
    finishCall: () => {},
  });
  await withFetch(
    async (_url, init) =>
      init.method === "GET" ? { ok: false, status: HTTP_NOT_FOUND, json: async () => ({}) } : { ok: true, status: HTTP_OK },
    async () => {
      await takt.el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );

  assert.equal(call.failureReason, "result-unknown:poll-provider-404");
});

test("Abfrage ohne Ergebnis: die naechste Abfrage steht nur als Frist an der Anrufzeile (jetzt plus Abfrage-Takt), kein weiterer Abruf von selbst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, store } = seedActiveCall();
  const ABFRAGE_TAKT_MS = 777;
  const fristen = [];
  const fristMeldungen = new EventEmitter();
  store.setzeAbfrageFrist = async ({ faelligAt }) => {
    fristen.push({ faelligAt, jetzt: Date.now() });
    fristMeldungen.emit("aenderung", "frist");
  };
  let abrufe = 0;
  const el = makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { ...ACCOUNT, resultPollMs: ABFRAGE_TAKT_MS } }),
    terminateAndBillCall,
    billThunk: () => () => {},
    finishCall: () => {},
  });
  await withFetch(
    async (_url, init) => {
      if (init.method === "GET") abrufe += 1;
      return { ok: true, status: HTTP_OK, json: async () => ({ status: "in-progress", transcript: [], metadata: {} }) };
    },
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [fristMeldungen] }, () => fristen.length === 2);
    },
  );
  assert.equal(abrufe, 1);
  const [vorAbruf, nachAbruf] = fristen;
  assert.ok(Date.parse(vorAbruf.faelligAt) - vorAbruf.jetzt > ABFRAGE_TAKT_MS);
  assert.ok(Date.parse(nachAbruf.faelligAt) - nachAbruf.jetzt <= ABFRAGE_TAKT_MS);
  assert.ok(Date.parse(nachAbruf.faelligAt) - nachAbruf.jetzt > 0);
});
