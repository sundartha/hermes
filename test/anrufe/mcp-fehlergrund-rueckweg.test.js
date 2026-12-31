import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools, pickTranscript } from "../../src/mcp/mcp-tools.js";
import { FAILURE_REASON_TEXTS } from "../../src/i18n/eingang.ts";
import { mcpServerOptions } from "../../src/mcp/mcp-server-info.js";
import { NOT_PLACED, failureReasonBase } from "../../src/begriffe/failure-reason.ts";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const CALL_ID = "call_p2a";
const HTTP_OK = 200;

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

async function startGatewayMock({ consultBody, callBody }) {
  const server = http.createServer((req, res) => {
    const body = req.url.includes("/consult") ? consultBody : callBody;
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function withGateway({ consultBody, callBody }, fn) {
  const mock = await startGatewayMock({ consultBody, callBody });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

async function awaitCallEvent({ consultBody, callBody, language = "de" }) {
  return withGateway({ consultBody, callBody }, async () => {
    const handlers = captureTools({ identity: null, scopedTenant: "tenant_p2a", consultAllowed: true, language });
    const result = await handlers.get("await_call_event")({ call_id: CALL_ID, after_event_id: undefined });
    return result.structuredContent;
  });
}

const RUNNING_CONSULT = { event: "none", eventId: null, questions: [] };
const DONE_CONSULT = { event: "done", eventId: null, questions: [] };

function finishedCall(overrides = {}) {
  return {
    status: "failed",
    transcript: [],
    summary: null,
    objectiveAchieved: "unclear",
    failureReason: null,
    result: null,
    ...overrides,
  };
}

test("1: terminaler Anruf MIT Grund - status+failure_reason befuellt, result_summary ist leer", async () => {
  const data = await awaitCallEvent({
    consultBody: DONE_CONSULT,
    callBody: finishedCall({ failureReason: "not-placed:invite-403-D51" }),
  });

  assert.equal(data.status, "failed");
  assert.equal(data.failure_reason, NOT_PLACED);
  assert.equal(data.result_summary, null, "ein gescheiterter Anruf liefert keinen Fehlschlagsatz, nur das Kennwort failure_reason");
  assert.equal(data.result_pending, false, "ein gescheiterter Anruf wartet auf kein Ergebnis");
});

test("2: POSITIV-KONTROLLE - laufender Anruf behaelt den Bestandsplatzhalter", async () => {
  const data = await awaitCallEvent({ consultBody: RUNNING_CONSULT, callBody: null });

  assert.equal(data.status, null);
  assert.equal(data.failure_reason, null);
  assert.equal(data.result_summary, null);
  assert.equal(data.result_pending, null, "solange der Anruf nicht beendet ist, ist result_pending null");
});

test("3: terminaler Anruf OHNE Grund - result_summary ist leer und es wird nicht gewartet", async () => {
  const data = await awaitCallEvent({ consultBody: DONE_CONSULT, callBody: finishedCall({ failureReason: null }) });

  assert.equal(data.status, "failed");
  assert.equal(data.failure_reason, null);
  assert.equal(data.result_summary, null);
  assert.equal(data.result_pending, false, "ein gescheiterter Anruf ohne Grund wartet auf kein Ergebnis");
});

test("4: D-5 unbekanntes Token - nur das Basis-Kennwort, das Roh-Token NICHT im Nutzertext", async () => {
  const RAW_TOKEN = "brandneu-nie-gesehen:42";
  const data = await awaitCallEvent({
    consultBody: DONE_CONSULT,
    callBody: finishedCall({ failureReason: RAW_TOKEN }),
  });

  assert.equal(data.result_summary, null, "statt eines Sammel-Satzes bleibt result_summary leer");
  assert.equal(data.failure_reason, failureReasonBase(RAW_TOKEN));
  assert.ok(!data.failure_reason.includes("42"));
  assert.ok(!JSON.stringify(data).includes("brandneu-nie-gesehen:42"));
});

test("5: Sprache - de/fr/en liefern dasselbe Kennwort und keinen Satz in der Anrufsprache", async () => {
  const reason = "not-placed:start-403";
  for (const language of ["de", "fr", "en"]) {
    const data = await awaitCallEvent({ consultBody: DONE_CONSULT, callBody: finishedCall({ failureReason: reason, language }) });
    assert.equal(data.result_summary, null, `${language}: kein Fehlschlagsatz in der Anrufsprache`);
    assert.equal(data.failure_reason, NOT_PLACED, `${language}: das Kennwort ist in jeder Sprache gleich`);
    assert.ok(!JSON.stringify(data).includes(FAILURE_REASON_TEXTS[language].phrases["not-placed"]), `${language}: die Phrase steht nicht im Ergebnis`);
  }
});

test("6a: wird das Ergebnis fertig, kurz nachdem die Abfrage noch die Auswertung gemeldet hat, antwortet await_call_event gleich mit done und Ergebnis", async () => {
  const summary = "Der Termin steht.";
  const { event, result_pending: kommtNoch, result_summary: zusammenfassung } = await awaitCallEvent({
    consultBody: { event: "evaluating", eventId: null, questions: [] },
    callBody: finishedCall({ status: "completed", auswertung: "fertig", summary }),
  });
  assert.deepEqual({ event, kommtNoch, zusammenfassung }, { event: "done", kommtNoch: false, zusammenfassung: summary });
});

for (const { fall, consultBody, event } of [
  { fall: "noch nichts passiert ist", consultBody: { event: "none", eventId: null, questions: [] }, event: "none" },
  { fall: "der Agent eine Rückfrage hat", consultBody: { event: "consult", eventId: "c0", questions: ["Passt auch 11 Uhr?"] }, event: "consult" },
  { fall: "der Anruf noch ausgewertet wird", consultBody: { event: "evaluating", eventId: null, questions: [] }, event: "evaluating" },
])
  test(`6c: meldet await_call_event, dass ${fall}, behauptet es nicht, es gebe nichts zu tun`, async () => {
    const data = await awaitCallEvent({ consultBody, callBody: finishedCall({ status: "completed", auswertung: "offen", summary: null, failureReason: null }) });
    assert.deepEqual(
      { event: data.event, next_steps: data.next_steps, no_next_steps: data.no_next_steps },
      { event, next_steps: [], no_next_steps: false },
    );
  });

test("6b: AWAIT_EVENT_OUTPUT-Kontrakt bleibt additiv - alle Bestandsfelder sind weiterhin da", async () => {
  const data = await awaitCallEvent({ consultBody: DONE_CONSULT, callBody: finishedCall({ failureReason: null }) });

  for (const field of [
    "event",
    "event_id",
    "questions",
    "result_summary",
    "result_pending",
    "next_steps",
    "reached",
    "counterparty_answer",
  ]) {
    assert.ok(Object.hasOwn(data, field), `Bestandsfeld ${field} fehlt`);
  }
  assert.ok(Object.hasOwn(data, "status"));
  assert.ok(Object.hasOwn(data, "failure_reason"));
});

for (const { fall, consultLoop } of [
  { fall: "mit Rückfrage-Kanal", consultLoop: true },
  { fall: "ohne Rückfrage-Kanal", consultLoop: false },
])
  test(`7: Verbindet sich ein KI-Assistent ${fall}, sagt ihm Hermes, einen Anruf mit not-placed nicht zu wiederholen`, () => {
    const { instructions } = mcpServerOptions({ uiEnabled: false, consultLoop });
    const fehlend = ['failure_reason starting with "not-placed"', "Do NOT retry the call"].filter((teil) => !instructions.includes(teil));
    assert.deepEqual(fehlend, [], "diese Teile fehlen in der ausgelieferten Anweisung, der Assistent könnte denselben Menschen erneut anrufen lassen");
  });

test("8: abgeschlossener Anruf mit ausstehender Auswertung meldet result_pending statt eines Warte-Platzhalters", () => {
  const completedCall = finishedCall({ status: "completed", auswertung: "offen", summary: null, failureReason: null });

  const result = pickTranscript(CALL_ID, completedCall);

  assert.equal(result.result_summary, null);
  assert.equal(result.result_pending, true, "ein abgeschlossener Anruf ohne ausgewertetes Ergebnis wartet auf die Auswertung");
});

test("8b: abgeschlossener Anruf mit Fehlergrund und ausstehender Auswertung meldet result_pending statt eines Satzes", () => {
  const budgetEndedCall = finishedCall({ status: "completed", auswertung: "offen", summary: null, failureReason: "budget-exhausted" });

  const result = pickTranscript(CALL_ID, budgetEndedCall);

  assert.equal(result.result_summary, null);
  assert.equal(result.result_pending, true, "auch mit Fehlergrund wartet ein abgeschlossener Anruf auf die Auswertung");
});

const SECRET_CARD = "4111 1111 1111 1111";
const SECRET_GOVERNMENT_ID = "L01X00T47";
const SECRET_PIN = "4711";
const RECORDING_URL = "https://media.example.invalid/aufnahme-p2a.mp3";
const AUDIO_PAYLOAD = "UklGRiQAAABXQVZFZm10";
const FIRST_TRANSCRIPT_TEXT = "Allererste Zeile ganz am Anfang";
const STATUS_LINE_LIMIT = 6;

function callWithRestrictedData(overrides = {}) {
  const transcript = [
    { role: "agent", text: FIRST_TRANSCRIPT_TEXT },
    { role: "counterparty", text: "Zweite Zeile" },
    { role: "agent", text: "Dritte Zeile" },
    { role: "counterparty", text: "Vierte Zeile" },
    { role: "agent", text: "Fuenfte Zeile" },
    { role: "counterparty", text: "Sechste Zeile" },
    { role: "agent", text: `Karte ${SECRET_CARD} notiert` },
    { role: "counterparty", text: `PIN ist ${SECRET_PIN}` },
  ];
  return {
    status: "completed",
    startedAt: "2026-11-04T10:00:00.000Z",
    endedAt: "2026-11-04T10:02:00.000Z",
    answeredAt: "2026-11-04T10:00:05.000Z",
    transcript,
    summary: `Zahlung mit Karte ${SECRET_CARD} vereinbart`,
    objectiveAchieved: "yes",
    failureReason: null,
    recordingUrl: RECORDING_URL,
    audio: AUDIO_PAYLOAD,
    ...overrides,
    result: {
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: `Zahlt mit Karte ${SECRET_CARD}` },
      nextSteps: [
        { who: "customer", what: `Karte ${SECRET_CARD} erneut nennen`, until: null },
        { who: "customer", what: `PIN ist ${SECRET_PIN}`, until: null },
        { who: "customer", what: `Personalausweisnummer ${SECRET_GOVERNMENT_ID} pruefen`, until: null },
      ],
    },
  };
}

async function runToolAgainstCall(toolName, args, callOverrides = {}) {
  return withGateway({ consultBody: DONE_CONSULT, callBody: callWithRestrictedData(callOverrides) }, async () => {
    const handlers = captureTools({ identity: null, scopedTenant: "tenant_p2a", consultAllowed: true, language: "de" });
    return handlers.get(toolName)(args);
  });
}

function assertNoRawTranscriptAudioOrSecrets(result) {
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SECRET_CARD), "Kartennummer unmaskiert in der Antwort");
  assert.ok(!serialized.includes(SECRET_GOVERNMENT_ID), "Kennnummer unmaskiert in der Antwort");
  assert.ok(!serialized.includes(`PIN ist ${SECRET_PIN}`), "Zugangsdaten unmaskiert in der Antwort");
  assert.ok(!serialized.includes(RECORDING_URL), "Aufnahme-Adresse in der Antwort");
  assert.ok(!serialized.includes(AUDIO_PAYLOAD), "Audio in der Antwort");
  const modelVisible = JSON.stringify({ content: result.content, structuredContent: result.structuredContent });
  assert.ok(!modelVisible.includes(FIRST_TRANSCRIPT_TEXT), "Rohtranskript in der Antwort");
  assert.ok(!Object.hasOwn(result.structuredContent, "transcript"));
}

function assertMaskedSummaryAndCard(data) {
  assert.equal(data.result_summary, "Zahlung mit Karte ****1111 vereinbart");
  assert.deepEqual(data.counterparty_answer, { kind: "agreed", text: "Zahlt mit Karte ****1111" });
  const [karte, pin, ausweis] = data.next_steps;
  assert.deepEqual(karte, { who: "customer", what: "Karte ****1111 erneut nennen", until: null });
  assert.ok(pin.what.includes("[restricted-credential]"));
  assert.ok(ausweis.what.includes("[restricted-government-id]"));
}

test("[NIE1] get_call_result liefert kein Rohtranskript und kein Audio und maskiert Zusammenfassung und Ergebniskarte", async () => {
  const result = await runToolAgainstCall("get_call_result", { call_id: CALL_ID, language: "de" });

  assertNoRawTranscriptAudioOrSecrets(result);
  assertMaskedSummaryAndCard(result.structuredContent);
});

test("[NIE1] await_call_event liefert kein Rohtranskript und kein Audio und maskiert Zusammenfassung und Ergebniskarte", async () => {
  const result = await runToolAgainstCall("await_call_event", { call_id: CALL_ID, after_event_id: undefined });

  assertNoRawTranscriptAudioOrSecrets(result);
  assert.equal(result.structuredContent.event, "done");
  assertMaskedSummaryAndCard(result.structuredContent);
});

test("[NIE1] get_call_status zeigt nur die letzten sechs Transkriptzeilen, maskiert und ohne Audio", async () => {
  const result = await runToolAgainstCall("get_call_status", { call_id: CALL_ID, language: "de" }, { status: "active", endedAt: null });

  assertNoRawTranscriptAudioOrSecrets(result);
  assert.equal(result.structuredContent.status, "in_progress");
  assert.equal(result.structuredContent.failure_reason, null);
  const lines = result.structuredContent.last_transcript_lines;
  assert.equal(lines.length, STATUS_LINE_LIMIT);
  assert.deepEqual(lines[0], { role: "agent", text: "Dritte Zeile" }, "die Zeile steht als Rolle und Text ohne Vorsatz");
  assert.ok(!JSON.stringify(result).includes("Zweite Zeile"), "mehr als sechs Transkriptzeilen");
  assert.deepEqual(lines[STATUS_LINE_LIMIT - 2], { role: "agent", text: "Karte ****1111 notiert" });
  assert.equal(lines[STATUS_LINE_LIMIT - 1].role, "counterparty");
  assert.ok(lines[STATUS_LINE_LIMIT - 1].text.includes("[restricted-credential]"));
});
