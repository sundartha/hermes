import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { MCP_HOP_TIMEOUT_MS } from "../../src/mcp/mcp-tools.js";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/eingang.ts";
import { CONSULT_EVENT } from "../../src/consult/delivery.ts";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { seedLaufenderAnruf, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const HTTP_OK = 200;

const ABBRUCH_ANRUF = "call_abbruch_anbieter_schweigt";
const ABBRUCH_GESPRAECH = "conv_abbruch_anbieter_schweigt";
const JE_ANFRAGE_MS = MCP_HOP_TIMEOUT_MS / 2 - 1;
const GRENZE = { timeout: 120_000 };

test("Schweigt ElevenLabs beim Abbruch eines Anrufs, bekommt der Kunde seine Antwort, bevor MCP_HOP_TIMEOUT_MS vergangen ist", GRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const srv = await starteHermesAufTestdatenbank({
    env: nachbau.umgebungFuerHermes,
    seed: seedState({ calls: [seedLaufenderAnruf({ id: ABBRUCH_ANRUF, provider: "elevenlabs", elevenlabsConversationId: ABBRUCH_GESPRAECH })] }),
  });
  try {
    await srv.hintergrund.anhalten();
    await uhrAnhalten(srv);
    const wege = ["GET", "DELETE"].map((methode) => ({ methode, pfad: `/v1/convai/conversations/${ABBRUCH_GESPRAECH}` }));
    for (const weg of wege) await nachbau.bestelle({ ...weg, ausbleibt: true, anzahl: "alle" });

    const abbruch = abrufMitFrist(`${srv.localUrl}/api/calls/${ABBRUCH_ANRUF}/cancel`, { method: "POST" });
    for (const weg of wege) {
      await warteAuf(
        () => `${weg.methode} bei ElevenLabs, nachdem alle Anfragen davor je hoechstens ${JE_ANFRAGE_MS} ms gewartet haben`,
        (signal) => nachbau.warteAufAnfragen({ signal }, weg),
        t.signal,
      );
      await uhrVorstellen(srv, JE_ANFRAGE_MS);
    }

    const antwort = await abbruch;
    assert.equal(antwort.status, HTTP_OK);
    const { status, line_hangup_confirmed: bestaetigt, hangup_attempted: versucht } = await antwort.json();
    assert.deepEqual({ status, bestaetigt, versucht }, { status: "cancelled", bestaetigt: false, versucht: true });
  } finally {
    await srv.stop();
  }
});

const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;
const PLACE_CALL_ARGS = { to: "+491511234", objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", language: "de" };

function sendReply(res, reply) {
  const isRaw = typeof reply.raw === "string";
  res.writeHead(reply.status, { "content-type": isRaw ? "text/plain" : "application/json" });
  res.end(isRaw ? reply.raw : JSON.stringify(reply.json));
}

async function withScriptedGateway(respond, run) {
  const requests = [];
  const server = http.createServer((req, res) => {
    req.resume();
    requests.push({ method: req.method, url: req.url });
    const reply = respond(req);
    if (reply) sendReply(res, reply);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(requests, server);
  } finally {
    delete process.env.GATEWAY_URL;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const callStartAnswers = (reply) => () => reply;

async function runTool(tool, args) {
  const handlers = captureToolHandlers(mitTexterzeugung({ identity: null, scopedTenant: "tenant_hop_absicherung", language: "de", consultAllowed: true }));
  return handlers.get(tool)(args);
}

async function assertToolErrorText({ respond, tool, args }, expectedText) {
  await withScriptedGateway(respond, async () => {
    const result = await runTool(tool, args);
    assert.equal(result.isError, true, `${tool} muss isError sein`);
    assert.equal(result.content[0].text, expectedText);
  });
}

const errorText = (code) => MCP_TEXTS.en.errors[code];

test("place_call: 4xx ohne Grund beim Anrufstart meldet den Statustext, nicht CALL_START_REJECTED", async () => {
  await assertToolErrorText(
    { respond: callStartAnswers({ status: HTTP_NOT_FOUND, json: {} }), tool: "place_call", args: PLACE_CALL_ARGS },
    errorText(MCP_ERROR_CODE.NOT_FOUND),
  );
});

test("cancel_call: Fehlerantwort ohne JSON-Koerper meldet den Statustext", async () => {
  await assertToolErrorText(
    { respond: () => ({ status: HTTP_NOT_FOUND, raw: "nicht gefunden" }), tool: "cancel_call", args: { call_id: "c_ohne_json" } },
    errorText(MCP_ERROR_CODE.NOT_FOUND),
  );
});

test("get_agent_number: agent null ist UPSTREAM_INCOMPLETE", async () => {
  await assertToolErrorText(
    { respond: () => ({ status: HTTP_OK, json: { agent: null } }), tool: "get_agent_number", args: { language: "de" } },
    errorText(MCP_ERROR_CODE.UPSTREAM_INCOMPLETE),
  );
});

test("get_agent_number: agent als Text statt Objekt ist UPSTREAM_INCOMPLETE", async () => {
  await assertToolErrorText(
    { respond: () => ({ status: HTTP_OK, json: { agent: "+4930123" } }), tool: "get_agent_number", args: { language: "de" } },
    errorText(MCP_ERROR_CODE.UPSTREAM_INCOMPLETE),
  );
});

test("get_agent_number: eine Antwort, die kein Objekt ist, ist UPSTREAM_INVALID", async () => {
  await assertToolErrorText(
    { respond: () => ({ status: HTTP_OK, json: "kein Objekt" }), tool: "get_agent_number", args: { language: "de" } },
    errorText(MCP_ERROR_CODE.UPSTREAM_INVALID),
  );
});

test("cancel_call: Abbruch mit AbortError wird ebenfalls zu HOP_TIMEOUT", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("This operation was aborted", "AbortError");
  });
  const result = await runTool("cancel_call", { call_id: "c_abort" });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, errorText(MCP_ERROR_CODE.HOP_TIMEOUT));
});

const callStarts = (requests) =>
  requests.filter((request) => request.method === "POST" && request.url === "/api/calls");

test("[NIE1] place_call: 5xx ohne Grund ist CALL_START_REJECTED, POST genau einmal", async () => {
  await withScriptedGateway(callStartAnswers({ status: HTTP_UNAVAILABLE, json: {} }), async (requests) => {
    const result = await runTool("place_call", PLACE_CALL_ARGS);
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, errorText(MCP_ERROR_CODE.CALL_START_REJECTED));
    assert.equal(callStarts(requests).length, 1);
  });
});

const HTTP_SERVER_ERROR = 500;

test("cancel_call: bei 500 ohne Grund bekommt das Modell den neutralen Text", async () => {
  await assertToolErrorText(
    { respond: () => ({ status: HTTP_SERVER_ERROR, json: {} }), tool: "cancel_call", args: { call_id: "c_serverfehler" } },
    errorText(MCP_ERROR_CODE.UPSTREAM_UNREACHABLE),
  );
});

test("await_call_event: 404 beim Abwarten der Rueckfrage meldet NOT_FOUND und fragt den Anruf nicht ab", async () => {
  await withScriptedGateway(() => ({ status: HTTP_NOT_FOUND, json: {} }), async (requests) => {
    const result = await runTool("await_call_event", { call_id: "c_fremd" });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, errorText(MCP_ERROR_CODE.NOT_FOUND));
    assert.deepEqual(
      requests.map((request) => `${request.method} ${request.url}`),
      ["GET /api/calls/c_fremd/consult"],
    );
  });
});

const nochOffen = (aufruf) =>
  Promise.race([aufruf.then(() => false), new Promise((resolve) => setImmediate(() => resolve(true)))]);

async function schweigendesGateway({ tool, args, fristMs }) {
  return withScriptedGateway(() => null, async (requests, server) => {
    steuereTestUhr({ art: "anhalten" });
    const angekommen = once(server, "request");
    const aufruf = runTool(tool, args);
    await angekommen;
    steuereTestUhr({ art: "vorstellen", ms: fristMs - 1 });
    assert.equal(await nochOffen(aufruf), true, `${tool} wartet nach ${fristMs - 1} ms noch auf Hermes`);
    steuereTestUhr({ art: "vorstellen", ms: 1 });
    assert.equal(await nochOffen(aufruf), false, `${tool} wartet nach ${fristMs} ms nicht mehr auf Hermes`);
    return { result: await aufruf, requests };
  });
}

for (const { tool, args } of [
  { tool: "cancel_call", args: { call_id: "c_hopfrist" } },
  { tool: "answer_consult", args: { call_id: "c_hopfrist", event_id: "e_hopfrist", status: "final", answers: ["x"] } },
  { tool: "check_inbox", args: {} },
  { tool: "get_call_status", args: { call_id: "c_hopfrist", language: "de" } },
]) {
  test(`${tool}: antwortet Hermes nicht, meldet das Werkzeug nach 60 Sekunden die Zeitüberschreitung`, GRENZE, async () => {
    const { result } = await schweigendesGateway({ tool, args, fristMs: 60_000 });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, errorText(MCP_ERROR_CODE.HOP_TIMEOUT));
  });
}

test("await_call_event: gibt es 25 Sekunden lang nichts Neues, ist das kein Fehler, sondern das Ereignis none ohne Fragen", GRENZE, async () => {
  const { result } = await schweigendesGateway({ tool: "await_call_event", args: { call_id: "c_hopfrist" }, fristMs: 25_000 });
  assert.notEqual(result.isError, true);
  assert.equal(result.structuredContent.event, CONSULT_EVENT.NONE);
  assert.equal(result.structuredContent.event_id, null);
  assert.deepEqual(result.structuredContent.questions, []);
});

test("[NIE1] place_call: bleibt die Antwort 60 Sekunden aus, ist der Start unbestätigt, und Hermes bekommt den Auftrag genau einmal", GRENZE, async () => {
  const { result, requests } = await schweigendesGateway({ tool: "place_call", args: PLACE_CALL_ARGS, fristMs: 60_000 });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, errorText(MCP_ERROR_CODE.CALL_START_UNCONFIRMED));
  assert.equal(callStarts(requests).length, 1);
});
