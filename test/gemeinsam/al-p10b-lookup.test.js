import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall, makeConfigOverrides } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOOKUP_MAX_FACTS } from "../../src/research/lookup-guard.ts";
import { makeJsonMessage, makeWriteSse, MOCK_USAGE } from "../anthropic-sse-fixtures.js";

const OWNER = "Jonas Beispiel";
const EXA_KEY = "test-alp10c-exa-key";

function message(content, stopReason) {
  return {
    id: "msg_alp10b",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: MOCK_USAGE,
  };
}

const writeSse = makeWriteSse(makeJsonMessage("msg_alp10b"));

const textOnly = (text) => message([{ type: "text", text }], "end_turn");
const UNWANTED_EXTRA_ROUNDTRIP_MARKER = "UNGEWOLLTER-ZUSATZ-ROUNDTRIP";

let anthropic;
let exa;
let queue = [];
let bodies = [];
let exaRequests = [];
let exaResults = [];
let exaHangs = false;
const hungResponses = [];

let store, config, inCall, withConfig;

const EXA_HIGHLIGHT = "Beleg";
const exaBody = (...titles) => ({
  requestId: "req_alp10c",
  results: titles.map((t, i) => ({
    id: `res_${i}`,
    title: t,
    url: "https://nie.example",
    highlights: [EXA_HIGHLIGHT],
    highlightScores: [0.9],
  })),
  costDollars: { total: 0.01 },
});
async function umgebungAufbauen() {
  anthropic = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const scripted = queue.shift() || textOnly(UNWANTED_EXTRA_ROUNDTRIP_MARKER);
      if (body.stream === true) return writeSse(res, scripted.content);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(scripted));
    });
  });
  await new Promise((r) => anthropic.listen(0, "127.0.0.1", r));

  exa = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      exaRequests.push({
        method: req.method,
        path: req.url,
        key: req.headers["x-api-key"],
        body: JSON.parse(raw || "{}"),
        at: Date.now(),
      });
      if (exaHangs) {
        hungResponses.push(res);
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(exaResults.shift() || exaBody()));
    });
  });
  await new Promise((r) => exa.listen(0, "127.0.0.1", r));

  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${anthropic.address().port}`;
  process.env.ANTHROPIC_API_KEY = "test-alp10b-key";
  process.env.EXA_API_BASE = `http://127.0.0.1:${exa.address().port}`;
  process.env.EXA_API_KEY = EXA_KEY;
  process.env.LOOKUP_ENABLED = "true";
  process.env.ASSISTANT_CONTEXT_ENABLED = "true";
  process.env.THINKING_SIGNAL_ENABLED = "true";
  const calls = [];
  for (let i = 1; i <= 22; i++) calls.push(seedCall({ id: `call_alp10b_${i}` }));
  calls.push(seedCall({ id: "call_alp10b_inbound", direction: "inbound" }));
  const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
  const { saeeBestand } = await import("./pglite-bestand.js");
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
      calls,
    }),
  );
  await speicher.zustandNachladen();
  for (const { id } of calls) await speicher.leseCall(id);
  store = speicher;
  ({ config } = await import("../../src/config.ts"));
  inCall = await import("../../src/research/in-call.ts");
  ({ withConfig } = makeConfigOverrides(config));
}
await umgebungAufbauen();

after(async () => {
  for (const res of hungResponses) res.destroy();
  anthropic?.closeAllConnections?.();
  exa?.closeAllConnections?.();
  if (anthropic) await new Promise((r) => anthropic.close(r));
  if (exa) await new Promise((r) => exa.close(r));
});

test("AL-P10b-5: jeder einzelne Faktor ist fail-closed (Secret, Tenant-Recht, Kontext-Kanal)", async () => {
  const call = store.getCall("call_alp10b_5");
  await withConfig("exaApiKey", "", async () => {
    assert.equal(inCall.lookupAvailableFor(call), false, "ohne Secret aktiv");
  });
  await withConfig("assistantContextEnabled", false, async () => {
    assert.equal(inCall.lookupAvailableFor(call), false, "ohne HINTERGRUND-Kanal aktiv");
  });
  const originalTenant = call.tenantId;
  call.tenantId = "tenant_ohne_recht";
  try {
    assert.equal(inCall.lookupAvailableFor(call), false, "ohne Tenant-Recht aktiv");
  } finally {
    call.tenantId = originalTenant;
  }
  const ended = { ...call, status: "completed" };
  assert.equal(inCall.lookupAvailableFor(ended), false, "beendeter Call aktiv");
});

const EXA_REQUEST_PRICE_CENTS = 0.7;
const EXA_PAGE_PRICE_CENTS = 0.1;

test("AL-P10c-3: die Suchgebuehr deckt die Exa-Preisliste fuer die tatsaechlich geholte Trefferzahl", () => {
  const needed = EXA_REQUEST_PRICE_CENTS + LOOKUP_MAX_FACTS * EXA_PAGE_PRICE_CENTS;
  assert.ok(
    config.research.lookupSearchFeeCents >= needed,
    `LOOKUP_SEARCH_FEE_CENTS=${config.research.lookupSearchFeeCents} deckt die Exa-Preisliste ` +
      `fuer LOOKUP_MAX_FACTS=${LOOKUP_MAX_FACTS} nicht (noetig: ${needed} Cent)`,
  );
});

test("AL-P10b-6: lookupProviderFor liefert nur mit lookupEnabled und Kontext-Kanal einen Provider", async () => {
  const call = store.getCall("call_alp10b_6");
  assert.equal(call.direction, "outbound");
  assert.equal(call.status, "active");
  assert.notEqual(inCall.lookupProviderFor(call), null, "alle Faktoren an");
  await withConfig("lookupEnabled", false, async () => {
    assert.equal(config.tenancy.assistantContextEnabled, true);
    assert.equal(inCall.lookupProviderFor(call), null, "ohne lookupEnabled");
  });
  await withConfig("assistantContextEnabled", false, async () => {
    assert.equal(config.research.lookupEnabled, true);
    assert.equal(inCall.lookupProviderFor(call), null, "ohne Kontext-Kanal");
  });
  assert.notEqual(inCall.lookupProviderFor(call), null, "Werte wiederhergestellt");
});

test("AL-P10b-7: lookupProviderFor sperrt je Schalter einzeln, obwohl alles andere passt", async () => {
  const call = store.getCall("call_alp10b_6");
  assert.equal(call.direction, "outbound");
  assert.equal(call.status, "active");
  assert.equal(config.research.lookupEnabled, true);
  assert.equal(config.tenancy.assistantContextEnabled, true);
  assert.notEqual(inCall.lookupProviderFor(call), null, "Kontrolle mit lookupEnabled an");
  await withConfig("lookupEnabled", false, async () => {
    assert.equal(config.tenancy.assistantContextEnabled, true);
    assert.equal(inCall.lookupProviderFor(call), null, "nur lookupEnabled aus");
  });
  await withConfig("assistantContextEnabled", false, async () => {
    assert.equal(config.research.lookupEnabled, true);
    assert.equal(inCall.lookupProviderFor(call), null, "nur assistantContextEnabled aus");
  });
  assert.notEqual(inCall.lookupProviderFor(call), null, "Werte wiederhergestellt");
});

test("AL-P10b-8: die Suche im Gespraech schreibt genau eine Betreiberzeile mit Ergebnis, Dauer und Faktenzahl", async () => {
  const call = store.getCall("call_alp10b_7");
  exaResults.push(exaBody("Treffer"));
  const zeilen = [];
  const original = console.log;
  console.log = (...teile) => zeilen.push(teile.join(" "));
  try {
    await inCall.performLookupRequest({
      call,
      toolUses: [{ name: inCall.LOOK_UP_TOOL_NAME, input: { query: "Oeffnungszeiten Bibliothek" } }],
      loopContinues: true,
    });
  } finally {
    console.log = original;
  }
  const fertig = zeilen.filter((z) => z.startsWith("[lookup]"));
  assert.equal(fertig.length, 1);
  assert.match(fertig[0], /^\[lookup\] fertig call=call_alp10b_7 ok=true dauer_ms=\d+ fakten=1$/);
});

test("AL-P10b-9: nur der Werkzeugaufruf look_up startet eine Suche, andere Werkzeuge davor und allein nicht", async () => {
  const call = store.getCall("call_alp10b_7");
  const anderes = { name: "end_call", input: { query: "Oeffnungszeiten Bibliothek" } };
  exaResults.length = 0;
  exaResults.push(exaBody("Treffer"));
  const ohne = await inCall.performLookupRequest({ call, toolUses: [anderes], loopContinues: true });
  assert.equal(ohne, null);
  assert.equal(exaResults.length, 1, "keine Suche ohne look_up");
  const mit = await inCall.performLookupRequest({
    call,
    toolUses: [anderes, { name: inCall.LOOK_UP_TOOL_NAME, input: { query: "Oeffnungszeiten Bibliothek" } }],
    loopContinues: true,
  });
  assert.notEqual(mit, null);
  assert.equal(exaResults.length, 0, "die Suche lief fuer look_up");
});
