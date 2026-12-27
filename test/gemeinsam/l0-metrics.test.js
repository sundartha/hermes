import test from "node:test";
import assert from "node:assert/strict";
import { LOG_PREFIX, createMetrics } from "../../src/elevenlabs/registry.ts";

function collector() {
  const entries = [];
  return { log: (kind, payload) => entries.push({ kind, payload }), entries };
}

test("T-L0-1: llmCall ist PII-frei (nur die vier Whitelist-Felder)", () => {
  const { log, entries } = collector();
  const m = createMetrics({ enabled: true, log });

  m.llmCall({ outcome: "success", attempts: 1, latencyMs: 5, breakerState: "closed", secret: "leak" });

  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "llm");
  assert.deepEqual(Object.keys(entries[0].payload).sort(), [
    "attempts",
    "breakerState",
    "latencyMs",
    "outcome",
  ]);
  assert.ok(!("secret" in entries[0].payload));
});

test("T-L0-1b (I13): llmCall traegt callId + Cache-Zaehler additiv, NUR wenn mitgegeben; fremde Felder bleiben draussen", () => {
  const { log, entries } = collector();
  const m = createMetrics({ enabled: true, log });

  m.llmCall({
    outcome: "success",
    attempts: 1,
    latencyMs: 5,
    breakerState: "closed",
    callId: "c1",
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 100,
    secret: "leak",
  });

  assert.equal(entries.length, 1);
  assert.deepEqual(Object.keys(entries[0].payload).sort(), [
    "attempts",
    "breakerState",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "callId",
    "latencyMs",
    "outcome",
  ]);
  assert.equal(entries[0].payload.callId, "c1");
  assert.equal(entries[0].payload.cache_creation_input_tokens, 20);
  assert.equal(entries[0].payload.cache_read_input_tokens, 100);
  assert.ok(!("secret" in entries[0].payload));
});

test("FIX1-4: llmCall traegt ALLE VIER Token-Sorten additiv (Whitelist erweitert, Bestandsform sonst unveraendert)", () => {
  const { log, entries } = collector();
  const m = createMetrics({ enabled: true, log });

  m.llmCall({
    outcome: "success",
    attempts: 1,
    latencyMs: 5,
    breakerState: "closed",
    callId: "c1",
    input_tokens: 5,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 100,
    output_tokens: 7,
  });

  assert.equal(entries.length, 1);
  assert.deepEqual(Object.keys(entries[0].payload).sort(), [
    "attempts",
    "breakerState",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "callId",
    "input_tokens",
    "latencyMs",
    "outcome",
    "output_tokens",
  ]);
  assert.equal(entries[0].payload.input_tokens, 5);
  assert.equal(entries[0].payload.cache_creation_input_tokens, 20);
  assert.equal(entries[0].payload.cache_read_input_tokens, 100);
  assert.equal(entries[0].payload.output_tokens, 7);
});

test("FIX1-5: kein Leck - Transkript/Prompt/Modelltext erreichen die llm-Metrik nie, nur Zahlen", () => {
  const { log, entries } = collector();
  const m = createMetrics({ enabled: true, log });

  m.llmCall({
    outcome: "success",
    attempts: 1,
    latencyMs: 5,
    breakerState: "closed",
    callId: "c1",
    input_tokens: 5,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 100,
    output_tokens: 7,
    transcript: "ich haette gern einen Termin",
    system: "Du bist Hermes",
    text: "Modelltext",
    messages: [{ role: "user", content: "geheim" }],
    apiKey: "sk-ant-geheim",
  });

  assert.equal(entries.length, 1);
  assert.deepEqual(Object.keys(entries[0].payload).sort(), [
    "attempts",
    "breakerState",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "callId",
    "input_tokens",
    "latencyMs",
    "outcome",
    "output_tokens",
  ]);
  const serialized = JSON.stringify(entries[0].payload);
  assert.ok(!serialized.includes("Termin"));
  assert.ok(!serialized.includes("Hermes"));
  assert.ok(!serialized.includes("sk-ant"));
  for (const field of ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]) {
    assert.equal(typeof entries[0].payload[field], "number");
  }
});

test("T-L0-2: Master-Schalter aus -> keine der drei Funktionen loggt (byte-identisch)", () => {
  const { log, entries } = collector();
  const m = createMetrics({ enabled: false, log });

  m.llmCall({ outcome: "success", attempts: 1, latencyMs: 5, breakerState: "closed" });
  m.logCallDenied({ grund: "sperrliste", country: "DE", language: "de" });
  m.logCallCapacity({ detail: "voll" });

  assert.equal(entries.length, 0);
});

test("LOG_PREFIX ist die [metrics]-Marke der Messzeilen", () => {
  assert.equal(LOG_PREFIX, "[metrics]");
});
