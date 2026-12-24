import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { LLM_PROVIDER } from "../../src/begriffe/llm-provider.ts";
import { makeConfigOverrides } from "../helpers.js";
import { DEEPSEEK_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const DEEPSEEK_FRIST_MS = 60_000;

const { withConfigOverrides } = makeConfigOverrides(config);
const DEEPSEEK_ANTWORT = {
  ok: true,
  status: HTTP_OK,
  json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
  text: async () => "",
};

async function deepseekSignalBei(requestTimeoutMs) {
  const signale = [];
  await withConfigOverrides({ llmProvider: LLM_PROVIDER.DEEPSEEK, deepseekApiKey: DEEPSEEK_SCHLUESSEL_BEISPIEL }, async () => {
    const provider = createLlmProvider({
      requestTimeoutMs,
      chatCompletionsFetch: (_url, init) => {
        signale.push(init.signal);
        return Promise.resolve(DEEPSEEK_ANTWORT);
      },
    });
    const zug = await provider.complete({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }] });
    assert.equal(zug.text, "ok");
  });
  return signale[0];
}

for (const frist of [undefined, 0]) {
  test(`deepseek-frist-aus-der-zeitquelle: Frist ${String(frist)} stellt keine Frist und der Aufruf gelingt`, async () => {
    assert.equal(await deepseekSignalBei(frist), undefined, "ohne positive Frist geht kein Fristsignal an den Anbieter");
  });
}

test("deepseek-frist-aus-der-zeitquelle: eine positive Frist geht als noch nicht abgelaufenes Fristsignal an den Anbieter", async () => {
  const signal = await deepseekSignalBei(DEEPSEEK_FRIST_MS);
  assert.ok(signal instanceof AbortSignal, "eine positive Frist kommt als Fristsignal aus der Zeitquelle beim Anbieter an");
  assert.equal(signal.aborted, false);
});
