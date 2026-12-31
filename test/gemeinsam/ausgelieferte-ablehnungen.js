import assert from "node:assert/strict";
import { withFetch } from "../helpers.js";
import { captureToolHandlers } from "./werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_ERROR = 500;
const HTTP_CONFLICT = 409;

const TARGET = "+12025550199";
const OBJECTIVE = "Book a table for two";
const OPENING_SENTENCE = "Here's what I'm calling about: Book a table for two.";

const TIMEOUT = Symbol("timeout");
const reply = (status, body) => ({ status, body });
const PLACE_ARGS = { to: TARGET, objective: OBJECTIVE, opening_sentence: OPENING_SENTENCE, language: "en" };
const CALL_ROUTE = "/api/calls/c1";
const STATE_ROUTE = "/api/state";
const CONSULT_ROUTE = `${CALL_ROUTE}/consult/answer`;
const CONSULT_ARGS = { call_id: "c1", event_id: "e1", answers: ["Tuesday"] };
const CALL_ARGS = { call_id: "c1", language: "en" };
const LIST_ARGS = { language: "en" };

const TOOL_FAILURES = Object.freeze([
  { tool: "list_calls", args: LIST_ARGS, routes: { [STATE_ROUTE]: reply(HTTP_OK, null) } },
  { tool: "list_calls", args: LIST_ARGS, routes: { [STATE_ROUTE]: reply(HTTP_OK, {}) } },
  { tool: "list_calls", args: LIST_ARGS, routes: { [STATE_ROUTE]: TIMEOUT } },
  { tool: "get_call_status", args: CALL_ARGS, routes: { [CALL_ROUTE]: reply(HTTP_NOT_FOUND, {}) } },
  { tool: "get_call_status", args: CALL_ARGS, routes: { [CALL_ROUTE]: reply(HTTP_FORBIDDEN, {}) } },
  { tool: "get_call_status", args: CALL_ARGS, routes: { [CALL_ROUTE]: reply(HTTP_UNPROCESSABLE, {}) } },
  {
    tool: "get_call_result",
    args: CALL_ARGS,
    routes: { [CALL_ROUTE]: reply(HTTP_OK, { status: "active", language: "en", transcript: [] }) },
  },
  {
    tool: "get_call_result",
    args: CALL_ARGS,
    routes: { [CALL_ROUTE]: reply(HTTP_OK, { status: "completed", language: "en", transcript: [] }) },
  },
  {
    tool: "place_call",
    args: { ...PLACE_ARGS, briefing: "My card number is 4111 1111 1111 1111, expiry 12/30" },
    routes: {},
  },
  {
    tool: "place_call",
    args: { ...PLACE_ARGS, briefing: "My SSN is 078-05-1120" },
    routes: {},
  },
  {
    tool: "place_call",
    args: { ...PLACE_ARGS, briefing: "The password: hunter2hunter2 opens the door" },
    routes: {},
  },
  {
    tool: "place_call",
    args: PLACE_ARGS,
    routes: { "/api/calls": TIMEOUT },
  },
  {
    tool: "place_call",
    args: PLACE_ARGS,
    routes: { "/api/calls": reply(HTTP_SERVER_ERROR, {}) },
  },
  {
    tool: "answer_consult",
    args: CONSULT_ARGS,
    routes: { [CONSULT_ROUTE]: reply(HTTP_BAD_REQUEST, {}) },
  },
  {
    tool: "answer_consult",
    args: CONSULT_ARGS,
    routes: { [CONSULT_ROUTE]: reply(HTTP_CONFLICT, {}) },
  },
]);

const FALLBACK_FAILURE = {
  tool: "list_calls",
  args: LIST_ARGS,
  routes: { [STATE_ROUTE]: reply(HTTP_SERVER_ERROR, {}) },
};

const DENIAL_REASONS = Object.freeze([
  "frozen",
  "tenant_unbekannt",
  "kyc",
  "keine_identitaet",
  "denylist",
  "format",
  "land",
  "stundenlimit",
  "ziel_limit",
  "abo",
  "allowlist",
  "keine_tenant_nummer",
  "herkunft",
  "minutes",
  "kein_preis",
  "gate_error",
]);

const denialCase = (reason) => ({
  tool: "place_call",
  args: PLACE_ARGS,
  routes: { "/api/calls": reply(HTTP_FORBIDDEN, { reason }) },
});

function gatewayStub(routes) {
  return async (url) => {
    const answer = routes[new URL(url).pathname] ?? reply(HTTP_NOT_FOUND, {});
    if (answer === TIMEOUT) throw Object.assign(new Error("Frist"), { name: "TimeoutError" });
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
}

async function deliveredText(fall) {
  const call = captureToolHandlers(mitTexterzeugung({ scopedTenant: "t_en", language: "en", consultAllowed: true })).get(fall.tool);
  const result = await withFetch(gatewayStub(fall.routes), () => call(fall.args ?? {}));
  const text = result.content.map((part) => part.text).join("\n");
  assert.match(text, /\S/, `${fall.tool}: keine Antwort`);
  return { text, isError: result.isError === true };
}

async function deliveredTexts(faelle, ausweichtext) {
  const texts = [];
  for (const fall of faelle) {
    const { text } = await deliveredText(fall);
    assert.notEqual(text, ausweichtext, `${fall.tool}: nur der Ausweichtext kam an, die Meldung wurde nicht erzeugt`);
    texts.push(text);
  }
  return texts;
}

export async function mcpErrorTexts() {
  const fallback = await deliveredText(FALLBACK_FAILURE);
  assert.equal(fallback.isError, true, "der Ausweichfall muss als Fehler ausgeliefert werden");
  const unknownDenial = await deliveredText(denialCase("unbekannter_grund_xyz"));
  const failures = await deliveredTexts(TOOL_FAILURES, fallback.text);
  const denials = await deliveredTexts(DENIAL_REASONS.map(denialCase), unknownDenial.text);
  return [fallback.text, unknownDenial.text, ...failures, ...denials];
}
