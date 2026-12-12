import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { H7C2B4B2_WERKZEUG_TOKEN as TOOL_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.IN_CALL_CONSULT_ENABLED = "true";

const { makeElevenLabsWebhookRoutes } = await import("../../src/routes/webhooks-elevenlabs.ts");
const { config } = await import("../../src/config.ts");

const HTTP_PAYMENT_REQUIRED = 402;
const NUTZUNG_AUFFRISCHEN_FRIST_MS = 500;
const TENANT_ID = "tenant_kostendecke_frist";
const CONVERSATION_ID = "conv_kostendecke_frist";
const FESTE_UHRZEIT_MS = Date.parse("2026-12-09T12:00:00Z");
const JETZT = new Date(FESTE_UHRZEIT_MS).toISOString();
const VOR_ZEHN_MINUTEN = "2026-12-09T11:50:00.000Z";
const FRIST_MELDUNG = "[budget] laufende Anrufe nicht binnen der Frist gelesen, Pruefung mit dem Stand des Prozesses";

config.voice.elevenLabsToolToken = TOOL_TOKEN;

const anruf = (id, beginn) => ({
  id,
  tenantId: TENANT_ID,
  direction: "outbound",
  status: "active",
  elevenlabsConversationId: CONVERSATION_ID,
  consults: [],
  context: { key_facts: [] },
  startedAt: beginn,
  answeredAt: beginn,
});

function speicherMitHaengenderDatenbank(sqlGerufen) {
  const gebunden = anruf("call_kostendecke_frist_gebunden", JETZT);
  return {
    load: () => ({ calls: [gebunden] }),
    aktiveAnrufeAlle: async () => [gebunden],
    attachActiveCall: async () => gebunden,
    getCall: () => gebunden,
    resolveProfile: () => ({ allowConsult: true, allowLookup: true }),
    nutzungAuffrischen: async () => true,
    activeCallsForSql: () => {
      sqlGerufen();
      return new Promise(() => {});
    },
    activeCallsFor: () => [anruf("call_kostendecke_frist_spiegel", VOR_ZEHN_MINUTEN)],
    liveBudgetExceeded: (_mandant, cents) => cents > 0,
  };
}

test("kostendecke-frist-prueft-mit-dem-spiegel: haengt das Lesen der laufenden Anrufe, prueft Hermes nach Ablauf des Weckers von 500 ms (NUTZUNG_AUFFRISCHEN_FRIST_MS in src/begriffe/speicher.ts) mit dem Spiegel des Prozesses und sperrt mit 402", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  let sqlGerufen;
  const sqlBegonnen = new Promise((fertig) => {
    sqlGerufen = fertig;
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsWebhookRoutes({
      store: speicherMitHaengenderDatenbank(sqlGerufen),
      config,
      consultSlots: { withOpenSlot: async (_id, _mandant, run) => ({ granted: true, value: await run() }) },
      onConsultRaised: async () => ({ kind: "rejected", reason: "frage_abgelehnt", facts: [] }),
      auditFor: () => () => {},
    }),
  );
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => new Promise((fertig) => server.close(fertig)));
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: FESTE_UHRZEIT_MS });

  const antwortKommt = abrufMitFrist(`http://127.0.0.1:${String(server.address().port)}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: CONVERSATION_ID, question: "Passt Donnerstag?" }),
  });
  await sqlBegonnen;
  t.mock.timers.tick(NUTZUNG_AUFFRISCHEN_FRIST_MS);
  const antwort = await antwortKommt;

  assert.equal(
    antwort.status,
    HTTP_PAYMENT_REQUIRED,
    "nach Ablauf des Weckers prueft Hermes die Kostendecke mit dem Spiegel des Prozesses, statt auf die haengende Datenbank zu warten",
  );
  assert.deepEqual(await antwort.json(), { error: "budget_tenant" });
  assert.ok(meldungen.includes(FRIST_MELDUNG), `erwartet die Meldung „${FRIST_MELDUNG}“`);
});

test("kostendecke-frist-prueft-mit-dem-spiegel: antwortet die Datenbank sofort, loescht Hermes den Wecker von 500 ms (NUTZUNG_AUFFRISCHEN_FRIST_MS in src/begriffe/speicher.ts) wieder, statt ihn stehen zu lassen", async (t) => {
  const gestellt = t.mock.method(globalThis, "setTimeout");
  const geloescht = t.mock.method(globalThis, "clearTimeout");
  const store = {
    ...speicherMitHaengenderDatenbank(() => {}),
    activeCallsForSql: async () => [],
  };
  const app = express();
  app.use(express.json());
  app.use(
    makeElevenLabsWebhookRoutes({
      store,
      config,
      consultSlots: { withOpenSlot: async (_id, _mandant, run) => ({ granted: true, value: await run() }) },
      onConsultRaised: async () => ({ kind: "rejected", reason: "frage_abgelehnt", facts: [] }),
      auditFor: () => () => {},
    }),
  );
  const server = http.createServer(app);
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => new Promise((fertig) => server.close(fertig)));

  const antwort = await abrufMitFrist(`http://127.0.0.1:${String(server.address().port)}/webhooks/elevenlabs/consult`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: CONVERSATION_ID, question: "Passt Donnerstag?" }),
  });
  await antwort.arrayBuffer();

  const alleGestellten = gestellt.mock.calls;
  const fristWecker = alleGestellten
    .filter((aufruf) => aufruf.arguments[1] === NUTZUNG_AUFFRISCHEN_FRIST_MS)
    .map((aufruf) => aufruf.result);
  assert.equal(fristWecker.length, 1, "erwartet genau einen Wecker mit der Frist fuer das Lesen der laufenden Anrufe");
  const geloeschteWecker = geloescht.mock.calls.map((aufruf) => aufruf.arguments[0]);
  assert.ok(
    geloeschteWecker.includes(fristWecker[0]),
    "nach dem rechtzeitigen Lesen der laufenden Anrufe loescht Hermes den Wecker der Frist wieder",
  );
});
