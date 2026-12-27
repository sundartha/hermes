import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";

import { beendeAnruf, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { voiceMinutesOf } from "../../src/billing/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { CONVERSATION_FAILED_UNVERIFIED_ORIGINATION } from "../fixtures/elevenlabs-conversations.js";
import { storeOpsFacade, withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const ZEITGRENZE_MS = 120_000;
const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const CALL_LAUFZEIT_S = 5;
const KONSTRUIERTE_DAUER_S = 42;
const ERWARTETE_MINUTEN_AB_ABHEBEN = 1;
const ZOMBIE_LAUFZEIT_S = 7300;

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
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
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

test("gemessener 403-Fall (Dauer 0): answeredAt bleibt der Zeitpunkt aus call.answered, die Meldung von ElevenLabs aendert die Buchung nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = await pollFixtureConversation(t, CONVERSATION_FAILED_UNVERIFIED_ORIGINATION);

  assert.equal(call.answeredAt, call.startedAt, "answeredAt kommt allein aus call.answered, Dauer 0 von ElevenLabs loescht es nicht");
  assert.equal(voiceMinutesOf(call), ERWARTETE_MINUTEN_AB_ABHEBEN, "gebucht wird ab call.answered, angefangene Minute");
  assert.equal(call.failureReason, "not-placed:invite-403-D51");
});

test("Anbieterfehler bei 42 Sekunden gemeldeter Dauer: answeredAt bleibt der Zeitpunkt aus call.answered, der Fehlergrund ist provider-error", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fixtureMit42s = {
    ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
    metadata: {
      ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata,
      call_duration_secs: KONSTRUIERTE_DAUER_S,
    },
  };
  const call = await pollFixtureConversation(t, fixtureMit42s);

  assert.equal(call.answeredAt, call.startedAt, "die Dauer von ElevenLabs zieht answeredAt nicht nach, es bleibt der Zeitpunkt aus call.answered");
  assert.equal(voiceMinutesOf(call), ERWARTETE_MINUTEN_AB_ABHEBEN, "gebucht wird ab call.answered, angefangene Minute");
  assert.equal(call.failureReason, "provider-error", "ein nach der Annahme vom Anbieter mit failed beendeter ausgehender Anruf traegt den Fehlergrund provider-error");
  assert.equal(call.answeredUnclearReason, null, "kein unklarer Grund, wenn die Dauer brauchbar war");
});

test("Abbruch eines laufenden Gespraechs mit gesetztem Anbieterfehler: answeredAt bleibt, vermerkt wird, dass das Gespraech noch lief", async () => {
  const conversation = {
    status: "in-progress",
    metadata: { call_duration_secs: 0, error: CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata.error },
  };
  const { call, store } = seedActiveCall();
  const abgehobenUm = call.answeredAt;
  const el = makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk: () => () => {},
    finishCall: () => {},
  });
  await store.endCallRecord(call.id, "cancelled");
  await withFetch(
    async (_url, init) =>
      init.method === "GET" ? { ok: true, status: HTTP_OK, json: async () => conversation } : { ok: true, status: HTTP_OK },
    () => el.endActiveCall(call.id),
  );

  assert.equal(call.answeredUnclearReason, "call_duration_secs_unknown_conversation_in_progress");
  assert.equal(call.answeredAt, abgehobenUm, "der Zeitpunkt des Abhebens bleibt, sonst wuerde das Gespraech nicht gebucht");
});

test("Dauer 0 ohne Anbieterfehler: answeredAt bleibt der Zeitpunkt aus call.answered, der Fehlergrund ist no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fixtureOhneFehler = {
    ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
    metadata: { ...CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata, error: null },
  };
  const call = await pollFixtureConversation(t, fixtureOhneFehler);

  assert.equal(call.answeredAt, call.startedAt, "answeredAt kommt allein aus call.answered, Dauer 0 von ElevenLabs loescht es nicht");
  assert.equal(voiceMinutesOf(call), ERWARTETE_MINUTEN_AB_ABHEBEN, "gebucht wird ab call.answered, angefangene Minute");
  assert.equal(call.failureReason, "no-answer", "Dauer 0 ohne gesprochene Zeile heisst: niemand hat abgenommen");
});

test("Poll-Obergrenze ueberschritten (Zombie-Anruf): failureReason = result-unknown:poll-timeout", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call, store } = seedActiveCall();
  call.startedAt = new Date(Date.now() - ZOMBIE_LAUFZEIT_S * MS_PER_SECOND).toISOString();
  call.answeredAt = call.startedAt;
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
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
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: ACCOUNT }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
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
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { ...ACCOUNT, resultPollMs: ABFRAGE_TAKT_MS } }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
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
