import assert from "node:assert/strict";
import { test } from "node:test";

import Anthropic from "@anthropic-ai/sdk";

import { config } from "../../src/config.ts";
import { activeLlmErrors, modellErgebnis } from "../../src/elevenlabs/llm/registry.ts";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";
import { makeConfigOverrides } from "../helpers.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const ANTHROPIC = { llmProvider: "anthropic" };

const mitStatus = (status, meldung = `HTTP ${status}`) => Object.assign(new Error(meldung), { status });

for (const { fall, anbieter, fehler, ergebnis } of [
  { fall: "läuft die Frist bei Anthropic ab", anbieter: ANTHROPIC, fehler: new Anthropic.APIConnectionTimeoutError(), ergebnis: "zeitueberschreitung" },
  { fall: "bricht die Verbindung zu Anthropic ab", anbieter: ANTHROPIC, fehler: new Anthropic.APIConnectionError({ message: "connection failed" }), ergebnis: "fehler" },
  { fall: "läuft die Frist beim OpenAI-kompatiblen Anbieter ab", anbieter: OPENAI_KOMPATIBEL, fehler: new DOMException("aborted due to timeout", "TimeoutError"), ergebnis: "zeitueberschreitung" },
  { fall: "antwortet das Modell mit 429", anbieter: ANTHROPIC, fehler: mitStatus(429), ergebnis: "429" },
  { fall: "antwortet das Modell mit 500", anbieter: ANTHROPIC, fehler: mitStatus(500), ergebnis: "fehler" },
  { fall: "antwortet das Modell mit 400 und nennt 429 nur im Text", anbieter: ANTHROPIC, fehler: mitStatus(400, "max_tokens: 429 is too small"), ergebnis: "fehler" },
  { fall: "hat der Fehler keinen Status", anbieter: ANTHROPIC, fehler: new Error("kaputt"), ergebnis: "fehler" },
])
  test(`Ergebnis eines Modellaufrufs in den Messwerten: ${fall}, heißt es ${ergebnis}`, async () => {
    const errors = await withConfigOverrides(anbieter, () => activeLlmErrors());

    assert.equal(modellErgebnis(fehler, errors), ergebnis);
  });
