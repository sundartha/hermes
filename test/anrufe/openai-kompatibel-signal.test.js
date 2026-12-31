import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { makeConfigOverrides } from "../helpers.js";
import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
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

test("openai-kompatibel-signal: ohne Frist bricht die Anfrage ab, sobald der Aufrufer abbricht, und nennt seinen Grund", async () => {
  const controller = new AbortController();
  const grund = new DOMException("Aufrufer hat abgebrochen", "AbortError");
  await mitOpenaiKompatibel(plainAnswer(), {}, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES, signal: controller.signal });
    controller.abort(grund);
    assert.equal(inits[0].signal?.reason, grund);
  });
});

const wartetAufAbbruch = (signal) => new Promise((_antwort, abbruch) => signal.addEventListener("abort", () => abbruch(signal.reason)));

test("openai-kompatibel-signal: bleibt die Antwort aus, bricht die Anfrage nach der eingestellten Frist mit TimeoutError ab", async () => {
  const fristen = await mitKurzerFrist(() =>
    withConfigOverrides(OPENAI_KOMPATIBEL, async () => {
      const provider = createLlmProvider({ requestTimeoutMs: 60_000, chatCompletionsFetch: (_url, { signal }) => wartetAufAbbruch(signal) });
      await assert.rejects(provider.complete({ model: MODEL, messages: MESSAGES }), { name: "TimeoutError" });
    }),
  );
  assert.deepEqual(fristen, [60_000]);
});

test("openai-kompatibel-signal: auch mit Frist bricht die Anfrage sofort ab, wenn der Aufrufer abbricht, und nennt seinen Grund", async () => {
  const controller = new AbortController();
  const grund = new DOMException("Aufrufer hat abgebrochen", "AbortError");
  await mitOpenaiKompatibel(plainAnswer(), { requestTimeoutMs: 60_000 }, async (provider, inits) => {
    await provider.complete({ model: MODEL, messages: MESSAGES, signal: controller.signal });
    assert.equal(inits[0].signal.aborted, false);
    controller.abort(grund);
    assert.equal(inits[0].signal.reason, grund);
  });
});

for (const frist of [0, -5, Number.NaN]) {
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
