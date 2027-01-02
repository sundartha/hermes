import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { MICRO_CENTS_PER_CENT } from "../../src/begriffe/abrechnung.ts";

const OWNER = "Jonas Beispiel";
const CALL_ID = "call_p8_breaker";
const PEER_NUMBER = "+4915112345678";

const SUMMARY_DECISION = { summary: "Alles erledigt.", actionItems: [], objective_achieved: true };

let mode = "fail";
let requestCount = 0;

function anthropicTextMessage(json) {
  return {
    id: "msg_p8_breaker_text",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: JSON.stringify(json) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  };
}

let server;
let store, summarizeCall, fetchPrecallBriefing;

server = http.createServer((req, res) => {
  req.on("data", () => {});
  req.on("end", () => {
    requestCount += 1;
    if (mode === "fail") {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "boom" } }));
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(anthropicTextMessage(SUMMARY_DECISION)));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-p8-breaker-key";
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.LLM_BREAKER_THRESHOLD = "1";
const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/testdatenbank-bestand.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(
  db,
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    calls: [
      seedCall({
        id: CALL_ID,
        tenantId: BOOTSTRAP_TENANT_ID,
        direction: "outbound",
        goal: "Termin verschieben",
        transcript: [
          { role: "agent", text: "Passt Freitag?" },
          { role: "caller", text: "Ja, passt." },
        ],
      }),
    ],
  }),
);
store = speicher;
({ summarizeCall, fetchPrecallBriefing } = await (await import("../../src/elevenlabs/registry.ts")).ladeSprachdienste());

after(async () => {
  await new Promise((r) => server.close(r));
});

const briefingArgs = () => ({
  objective: "Termin verschieben",
  ownerNotes: null,
  constraints: null,
  to: PEER_NUMBER,
  tenantId: BOOTSTRAP_TENANT_ID,
});

test("BR1 ein fehlschlagender Briefing-Aufruf oeffnet den Briefing-Breaker: zweiter Aufruf -> sofort null, KEIN zweiter Request", async () => {
  mode = "fail";
  const before = requestCount;

  const first = await fetchPrecallBriefing(briefingArgs());
  assert.equal(first, null, "erster Aufruf scheitert am HTTP-500");
  const afterFirst = requestCount;
  assert.equal(afterFirst, before + 1, "erster Aufruf loest genau EINEN Request aus");
  const usageAfterFirst = { ...(await store.usageOf(BOOTSTRAP_TENANT_ID)) };
  assert.ok(
    usageAfterFirst.costCents * MICRO_CENTS_PER_CENT + usageAfterFirst.costMicroCentsRem > 0,
    "der gesendete 500er bucht eine Schaetzung",
  );

  const second = await fetchPrecallBriefing(briefingArgs());
  assert.equal(second, null, "zweiter Aufruf ist sofort null (Breaker offen)");
  assert.equal(requestCount, afterFirst, "Breaker offen -> KEIN zweiter HTTP-Request");
  assert.deepEqual(
    await store.usageOf(BOOTSTRAP_TENANT_ID),
    usageAfterFirst,
    "Breaker-open darf keine weitere Buchung ausloesen",
  );
});

test("BR2 der Gespraechs-Breaker bleibt UNBERUEHRT: summarizeCall liefert weiterhin ein Ergebnis", async () => {
  mode = "fail";
  await fetchPrecallBriefing(briefingArgs());
  const anfragenBisOffen = requestCount;
  assert.equal(await fetchPrecallBriefing(briefingArgs()), null);
  assert.equal(requestCount, anfragenBisOffen, "der Briefing-Breaker ist offen: ein weiterer Aufruf loest keine Anfrage aus");

  mode = "summary";
  const call = await store.leseCall(CALL_ID);
  const result = await summarizeCall(call, null, { imPosteingang: false });
  assert.ok(result, "summarizeCall darf NICHT durch den fremden (Briefing-)Breaker blockiert werden");
  assert.equal((await store.leseCall(CALL_ID)).summary, SUMMARY_DECISION.summary);
});
