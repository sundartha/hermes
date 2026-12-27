import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { makeConfigOverrides } from "../helpers.js";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const MODEL = "deepseek-v4-pro";

const ANTWORT = {
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
  text: async () => "",
};

async function mitOpenaiKompatibel(pruefung) {
  const seen = [];
  await withConfigOverrides(
    OPENAI_KOMPATIBEL,
    async () => {
      const provider = createLlmProvider({
        chatCompletionsFetch: (url, init) => {
          seen.push(JSON.parse(init.body));
          return Promise.resolve(ANTWORT);
        },
      });
      await pruefung(provider, seen);
    },
  );
}

test("openai-kompatibel-wachen: cachePrefix und system stehen nicht als eigene Felder im Koerper, system wird erste Nachricht", async () => {
  await mitOpenaiKompatibel(async (provider, seen) => {
    await provider.complete({
      model: MODEL,
      cachePrefix: true,
      system: "Du bist Hermes.",
      messages: [{ role: "user", content: "x" }],
    });
    assert.deepEqual(Object.keys(seen[0]), ["model", "messages"]);
    assert.deepEqual(seen[0].messages[0], { role: "system", content: "Du bist Hermes." });
  });
});

test("openai-kompatibel-wachen: tools ohne Wert scheitert lokal, ohne dass eine Anfrage rausgeht", async () => {
  await mitOpenaiKompatibel(async (provider, seen) => {
    await assert.rejects(provider.complete({ model: MODEL, tools: undefined, messages: [] }), {
      name: "TypeError",
      message: "OpenAI-kompatibler Anbieter: tools fehlt",
    });
    assert.equal(seen.length, 0);
  });
});

test("openai-kompatibel-wachen: messages ohne Wert scheitert lokal, ohne dass eine Anfrage rausgeht", async () => {
  await mitOpenaiKompatibel(async (provider, seen) => {
    await assert.rejects(provider.complete({ model: MODEL, messages: undefined }), {
      name: "TypeError",
      message: "OpenAI-kompatibler Anbieter: messages fehlt",
    });
    assert.equal(seen.length, 0);
  });
});
