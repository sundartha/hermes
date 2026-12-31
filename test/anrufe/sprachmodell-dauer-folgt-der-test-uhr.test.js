import assert from "node:assert/strict";
import { test } from "node:test";

import { createLlmClient } from "../../src/elevenlabs/llm/registry.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const ANTWORT = { content: [{ type: "text", text: "Zahnreinigung vereinbaren." }], usage: { input_tokens: 60, output_tokens: 25 } };

for (const { fall, dauerMs, antworte, erwartet } of [
  {
    fall: "Antwortet das Sprachmodell nach 4321 ms",
    dauerMs: 4321,
    antworte: () => Promise.resolve(ANTWORT),
    erwartet: { outcome: "success", latencyMs: 4321, attempts: 1 },
  },
  {
    fall: "Lehnt das Sprachmodell die Anfrage nach 2345 ms mit 400 ab",
    dauerMs: 2345,
    antworte: () => Promise.reject(Object.assign(new Error("HTTP 400"), { status: 400 })),
    erwartet: { outcome: "non-transient", latencyMs: 2345, attempts: 1 },
  },
])
  test(`${fall}, meldet Hermes genau diese Dauer`, async () => {
    steuereTestUhr({ art: "anhalten" });
    const gemeldet = [];
    const modell = createLlmClient({
      config: withConfigNamespaces({
        llmRequestTimeoutMs: 30_000,
        llmMaxRetries: 2,
        llmBackoffMs: 1,
        llmBreakerThreshold: 5,
        llmBreakerWindowMs: 10_000,
        llmBreakerCooldownMs: 30_000,
      }),
      zweck: "zusammenfassung",
      metrics: { llmCall: ({ outcome, latencyMs, attempts }) => gemeldet.push({ outcome, latencyMs, attempts }) },
      messagesCreate: () => {
        steuereTestUhr({ art: "vorstellen", ms: dauerMs });
        return antworte();
      },
    });
    await Promise.allSettled([modell.complete({})]);
    assert.deepEqual(gemeldet, [erwartet]);
  });
