import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { makeConfigOverrides } from "../helpers.js";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const MODEL = "deepseek-v4-pro";
const MESSAGES = [{ role: "user", content: "x" }];

const answer = (json) => ({ ok: true, status: 200, json: async () => json, text: async () => "" });
const plainAnswer = () => answer({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

async function mitOpenaiKompatibel(response, options, pruefung) {
  const inits = [];
  await withConfigOverrides(
    OPENAI_KOMPATIBEL,
    async () => {
      const provider = createLlmProvider({
        ...options,
        chatCompletionsFetch: (url, init) => {
          inits.push(init);
          return Promise.resolve(response);
        },
      });
      await pruefung(provider, inits);
    },
  );
}

test("openai-kompatibel-signal: ohne Aufrufer-Signal und ohne Frist geht kein Signal mit", async () => {
  await mitOpenaiKompatibel(plainAnswer(), {}, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES });
    assert.equal(inits[0].signal, undefined);
  });
});

test("openai-kompatibel-signal: nur ein Aufrufer-Signal geht unveraendert mit", async () => {
  const controller = new AbortController();
  await mitOpenaiKompatibel(plainAnswer(), {}, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES, signal: controller.signal });
    assert.equal(inits[0].signal, controller.signal);
  });
});

test("openai-kompatibel-signal: positive Frist gibt ein noch nicht abgelaufenes Signal mit", async () => {
  await mitOpenaiKompatibel(plainAnswer(), { requestTimeoutMs: 60_000 }, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES });
    assert.ok(inits[0].signal instanceof AbortSignal);
    assert.equal(inits[0].signal.aborted, false);
  });
});

test("openai-kompatibel-signal: Aufrufer-Signal und Frist zusammen brechen mit dem Aufrufer ab", async () => {
  const controller = new AbortController();
  await mitOpenaiKompatibel(plainAnswer(), { requestTimeoutMs: 60_000 }, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES, signal: controller.signal });
    assert.notEqual(inits[0].signal, controller.signal);
    assert.equal(inits[0].signal.aborted, false);
    controller.abort();
    assert.equal(inits[0].signal.aborted, true);
  });
});

for (const frist of [0, -5, Number.NaN, "60000"]) {
  test(`openai-kompatibel-signal: Frist ${String(frist)} gibt kein Signal mit`, async () => {
    await mitOpenaiKompatibel(plainAnswer(), { requestTimeoutMs: frist }, async (provider, inits) => {
      await provider.complete({ model: MODEL, messages: MESSAGES });
      assert.equal(inits[0].signal, undefined);
    });
  });
}

test("openai-kompatibel-signal: Antwort ohne Nachricht liefert leeren Text und keine Werkzeugaufrufe", async () => {
  await mitOpenaiKompatibel(answer({ choices: [{ finish_reason: "stop" }] }), {}, async (provider) => {
    const turn = await provider.complete({ model: MODEL, messages: MESSAGES });
    assert.equal(turn.text, "");
    assert.deepEqual(turn.toolCalls, []);
    assert.equal(turn.stopReason, "stop");
  });
});

test("openai-kompatibel-signal: Werkzeugaufruf ohne function-Angabe scheitert mit der Meldung ohne Namen", async () => {
  const json = { choices: [{ message: { content: "", tool_calls: [{ id: "call_1" }] }, finish_reason: "tool_calls" }] };
  await mitOpenaiKompatibel(answer(json), {}, async (provider) => {
    await assert.rejects(provider.complete({ model: MODEL, messages: MESSAGES }), {
      message: "OpenAI-kompatibler Anbieter: Werkzeugaufruf ohne Namen (Aufruf call_1)",
    });
  });
});
