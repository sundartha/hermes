import assert from "node:assert/strict";
import http from "node:http";
import { test, before, after, beforeEach } from "node:test";

import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const MCP_ERROR_CODE = {
  UPSTREAM_INVALID: "upstream_invalid",
  UPSTREAM_INCOMPLETE: "upstream_incomplete",
  UPSTREAM_UNREACHABLE: "upstream_unreachable",
  CALL_START_UNCONFIRMED: "call_start_unconfirmed",
  NOT_FOUND: "not_found",
  NOT_PERMITTED: "not_permitted",
  REQUEST_REJECTED: "request_rejected",
  CALL_START_REJECTED: "call_start_rejected",
};
const FEHLERTEXT = {
  [MCP_ERROR_CODE.UPSTREAM_INVALID]: "The phone agent did not return a valid response. Please try again later.",
  [MCP_ERROR_CODE.UPSTREAM_INCOMPLETE]: "The phone agent returned an incomplete response. Please try again later.",
  [MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]: "The phone agent is currently unavailable. Please try again later.",
  [MCP_ERROR_CODE.CALL_START_UNCONFIRMED]:
    "Timed out while starting the call - the call may already be running. Do NOT call " +
    "place_call again blindly: check list_calls or get_call_status instead to see the " +
    "current state.",
  [MCP_ERROR_CODE.NOT_FOUND]: "No call with this ID was found for your account. list_calls shows the recent calls.",
  [MCP_ERROR_CODE.NOT_PERMITTED]: "This action is not available for your Hermes account.",
  [MCP_ERROR_CODE.REQUEST_REJECTED]: "The request was rejected. Please check the input and try again.",
  [MCP_ERROR_CODE.CALL_START_REJECTED]:
    "The call could not be started. Please check the status with list_calls before calling again.",
};
const TEXT_ANRUFPAUSE =
  "Outbound calls are temporarily paused by the Hermes operator. No call was placed. " +
  "Please try again later.";
const PLACE_ARGS = {
  to: "+4915112345678",
  objective: "Termin vereinbaren",
  opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
  language: "en",
};

let gateway;
let antwort;
let anfragen;
const haengende = new Set();

before(async () => {
  gateway = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      anfragen.push({ method: req.method, url: req.url, body: Buffer.concat(teile).toString() });
      if (antwort.haengen) {
        for (const abbrechen of haengende) abbrechen();
        return;
      }
      res.writeHead(antwort.status, { "Content-Type": "application/json" });
      res.end(antwort.roh ?? JSON.stringify(antwort.body ?? {}));
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  process.env.GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
});

after(async () => {
  delete process.env.GATEWAY_URL;
  await new Promise((resolve) => gateway.close(resolve));
});

beforeEach(() => {
  anfragen = [];
  antwort = { status: 200, body: {} };
});

function werkzeug(name) {
  return captureToolHandlers(mitTexterzeugung({ identity: null, scopedTenant: "tenant_gateway_vorlauf", language: "en", consultAllowed: true })).get(name);
}

async function platziere(args = PLACE_ARGS) {
  return werkzeug("place_call")(args);
}

async function mitAbbruch(name, lauf) {
  const original = AbortSignal.timeout;
  AbortSignal.timeout = () => {
    const controller = new AbortController();
    haengende.add(() => controller.abort(new DOMException("Zeitablauf (Testattrappe)", name)));
    return controller.signal;
  };
  try {
    return await lauf();
  } finally {
    AbortSignal.timeout = original;
    haengende.clear();
  }
}

const STATUS_FAELLE = [
  { status: 500, body: {}, erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_REJECTED] },
  { status: 599, body: {}, erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_REJECTED] },
  { status: 500, body: { reason: 5 }, erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_REJECTED] },
  { status: 500, body: { reason: "frozen" }, erwartet: TEXT_ANRUFPAUSE },
  { status: 499, body: {}, erwartet: FEHLERTEXT[MCP_ERROR_CODE.REQUEST_REJECTED] },
  { status: 600, body: {}, erwartet: FEHLERTEXT[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE] },
  { status: 400, body: { error: "objective ist zu lang." }, erwartet: FEHLERTEXT[MCP_ERROR_CODE.REQUEST_REJECTED] },
  { status: 400, body: { error: "Bitte die Rufnummer pruefen" }, erwartet: FEHLERTEXT[MCP_ERROR_CODE.REQUEST_REJECTED] },
  { status: 400, body: { error: 5 }, erwartet: FEHLERTEXT[MCP_ERROR_CODE.REQUEST_REJECTED] },
  { status: 404, body: { error: "versteckt" }, erwartet: FEHLERTEXT[MCP_ERROR_CODE.NOT_FOUND] },
  { status: 400, body: { error: "versteckt", reason: "frozen" }, erwartet: TEXT_ANRUFPAUSE },
  { status: 400, roh: "kein json", erwartet: FEHLERTEXT[MCP_ERROR_CODE.REQUEST_REJECTED] },
  { status: 500, roh: "null", erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_REJECTED] },
  { status: 403, roh: "null", erwartet: FEHLERTEXT[MCP_ERROR_CODE.NOT_PERMITTED] },
];

for (const { status, body, roh, erwartet } of STATUS_FAELLE) {
  test(`mcp-gateway-vorlauf: place_call bei Status ${String(status)} und Antwort ${roh ?? JSON.stringify(body)} meldet den passenden Text`, async () => {
    antwort = { status, body, roh };
    const result = await platziere();
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, erwartet);
  });
}

const ABBRUCH_FAELLE = [
  { name: "TimeoutError", language: "en", erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_UNCONFIRMED] },
  { name: "TimeoutError", language: "de", erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_UNCONFIRMED] },
  { name: "AbortError", language: "en", erwartet: FEHLERTEXT[MCP_ERROR_CODE.CALL_START_UNCONFIRMED] },
  { name: "SonstigerFehler", language: "en", erwartet: FEHLERTEXT[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE] },
  { name: "SonstigerFehler", language: "de", erwartet: FEHLERTEXT[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE] },
];

test("mcp-gateway-vorlauf: Zeitablauf und Abbruch beim Anrufstart melden CALL_START_UNCONFIRMED, ein anderer Fehler nicht, auch bei deutschem Auftrag auf Englisch", async () => {
  for (const { name, language, erwartet } of ABBRUCH_FAELLE) {
    antwort = { haengen: true };
    const result = await mitAbbruch(name, () => platziere({ ...PLACE_ARGS, language }));
    assert.equal(result.isError, true, `${name}, ${language}`);
    assert.equal(result.content[0].text, erwartet, `${name}, ${language}`);
  }
});

test("mcp-gateway-vorlauf: place_call sendet den Koerper als JSON, ein Abbruch ohne Koerper sendet keinen", async () => {
  antwort = { status: 200, body: { callId: "c_vorlauf" } };
  await platziere();
  assert.equal(anfragen[0].method, "POST");
  assert.equal(anfragen[0].url, "/api/calls");
  assert.deepEqual(JSON.parse(anfragen[0].body), PLACE_ARGS);
  await werkzeug("cancel_call")({ call_id: "c_vorlauf" });
  assert.equal(anfragen[1].method, "POST");
  assert.equal(anfragen[1].url, "/api/calls/c_vorlauf/cancel");
  assert.equal(anfragen[1].body, "");
  await werkzeug("get_call_status")({ call_id: "c_vorlauf", language: "en" });
  assert.equal(anfragen[2].method, "GET");
  assert.equal(anfragen[2].body, "");
});

const NAME_FAELLE = [
  { eingabe: "  Anna Beispiel  ", erwartet: "Anna Beispiel" },
  { eingabe: "   ", erwartet: null },
  { eingabe: "", erwartet: null },
  { eingabe: undefined, erwartet: null },
];

for (const { eingabe, erwartet } of NAME_FAELLE) {
  test(`mcp-gateway-vorlauf: Empfaengername ${JSON.stringify(eingabe)} wird zu ${JSON.stringify(erwartet)}`, async () => {
    antwort = { status: 200, body: { callId: "c_name" } };
    const result = await platziere({ ...PLACE_ARGS, recipient_name: eingabe });
    assert.equal(result.structuredContent.recipient_name, erwartet);
    assert.equal(result.structuredContent.call_id, "c_name");
  });
}

const FELD_FAELLE = [
  { tool: "place_call", args: PLACE_ARGS, body: { callId: 5 }, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "place_call", args: PLACE_ARGS, body: {}, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "place_call", args: PLACE_ARGS, roh: "null", code: MCP_ERROR_CODE.UPSTREAM_INVALID },
  { tool: "place_call", args: PLACE_ARGS, roh: '"text"', code: MCP_ERROR_CODE.UPSTREAM_INVALID },
  { tool: "get_agent_number", args: { language: "en" }, body: { agent: "x" }, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "get_agent_number", args: { language: "en" }, body: { agent: null }, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "get_agent_number", args: { language: "en" }, body: {}, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "check_inbox", args: {}, body: { entries: {}, remaining: 1 }, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
  { tool: "check_inbox", args: {}, body: { entries: [], remaining: "1" }, code: MCP_ERROR_CODE.UPSTREAM_INCOMPLETE },
];

for (const { tool, args, body, roh, code } of FELD_FAELLE) {
  test(`mcp-gateway-vorlauf: ${tool} bei Antwort ${roh ?? JSON.stringify(body)} meldet ${code}`, async () => {
    antwort = { status: 200, body, roh };
    const result = await werkzeug(tool)(args);
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, FEHLERTEXT[code]);
  });
}

test("mcp-gateway-vorlauf: vollstaendige Antworten passieren die Pflichtfeld-Pruefung", async () => {
  antwort = { status: 200, body: { entries: [], remaining: 0 } };
  const leer = await werkzeug("check_inbox")({});
  assert.equal(leer.isError, undefined);
  antwort = { status: 200, body: { agent: { number: "+4930123", owner: "Firma" } } };
  const nummer = await werkzeug("get_agent_number")({ language: "en" });
  assert.equal(nummer.isError, undefined);
  assert.match(nummer.content[0].text, /\+4930123/);
});

test("mcp-gateway-vorlauf: 403 mit Grund bei cancel_call liefert den Ablehnungstext, ohne Grund den Nicht-erlaubt-Text", async () => {
  antwort = { status: 403, body: { reason: "frozen" } };
  const mitGrund = await werkzeug("cancel_call")({ call_id: "c1" });
  assert.equal(mitGrund.content[0].text, TEXT_ANRUFPAUSE);
  antwort = { status: 403, body: {} };
  const ohneGrund = await werkzeug("cancel_call")({ call_id: "c1" });
  assert.equal(ohneGrund.content[0].text, FEHLERTEXT[MCP_ERROR_CODE.NOT_PERMITTED]);
});
