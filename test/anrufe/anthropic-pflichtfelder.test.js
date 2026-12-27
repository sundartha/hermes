import assert from "node:assert/strict";
import { test, after } from "node:test";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const MODEL = "claude-haiku-4-5";
const PFLICHTFELD_FEHLT = /Anthropic-Adapter: Pflichtfeld fehlt/;
const NACHRICHTEN = Object.freeze({ methode: "POST", pfad: "/v1/messages" });

const nachbau = await starteNachbau({ after });
process.env.ANTHROPIC_BASE_URL = nachbau.url;
process.env.ANTHROPIC_API_KEY = ANTHROPIC_SCHLUESSEL_BEISPIEL;
const { createLlmProvider } = await import("../../src/elevenlabs/llm/registry.ts");

const ganzeAnfrage = { model: MODEL, maxTokens: 16, messages: [] };
const ohneFeld = [
  ["model kein String", { ...ganzeAnfrage, model: 42 }],
  ["max_tokens keine Zahl", { model: MODEL, messages: [] }],
  ["messages kein Array", { model: MODEL, maxTokens: 16 }],
];

for (const [name, request] of ohneFeld) {
  test(`Pflichtfelder: ${name} scheitert lokal und erreicht den Anbieter nicht`, async () => {
    const vorher = await nachbau.anfragen(NACHRICHTEN);
    await assert.rejects(createLlmProvider().complete(request), PFLICHTFELD_FEHLT);
    assert.equal((await nachbau.anfragen(NACHRICHTEN)).length, vorher.length, "beim Anbieter kommt keine weitere Anfrage an");
  });
}

test("Pflichtfelder: eine vollstaendige Anfrage erreicht den Anbieter", async () => {
  const vorher = await nachbau.anfragen(NACHRICHTEN);
  const provider = createLlmProvider();
  const turn = await provider.complete(ganzeAnfrage);
  assert.equal(turn.text, "Das ist eine Antwort des Ersatzes.");
  const neue = (await nachbau.anfragen(NACHRICHTEN)).slice(vorher.length);
  assert.equal(neue.length, 1);
  const { model, max_tokens: maxTokens, messages } = JSON.parse(neue[0].inhalt);
  assert.equal(model, MODEL);
  assert.equal(maxTokens, 16);
  assert.deepEqual(messages, []);
});

test("Wachen: ein vorhandener Schluessel tools ohne Wert nennt tools als Ursache", async () => {
  const provider = createLlmProvider({ messagesCreate: () => Promise.resolve({}) });
  await assert.rejects(
    provider.complete({ model: MODEL, messages: [], tools: undefined }),
    new TypeError("Anthropic-Adapter: tools fehlt"),
  );
});

test("Wachen: ein vorhandener Schluessel messages ohne Wert nennt messages als Ursache", async () => {
  const provider = createLlmProvider({ messagesCreate: () => Promise.resolve({}) });
  await assert.rejects(
    provider.complete({ model: MODEL, messages: undefined }),
    new TypeError("Anthropic-Adapter: messages fehlt"),
  );
});

function providerReturning(resp) {
  const seen = [];
  const provider = createLlmProvider({
    messagesCreate: (params) => {
      seen.push(params);
      return Promise.resolve(resp);
    },
  });
  return { provider, seen };
}

const usageTabelle = [
  ["Eingabe ohne Ausgabe", { input_tokens: 5 }],
  ["Ausgabe ohne Eingabe", { output_tokens: 5 }],
  ["kein usage", undefined],
];

for (const [name, usage] of usageTabelle) {
  test(`Verbrauch: ${name} gilt als nicht gemeldet`, async () => {
    const { provider } = providerReturning({ content: [], usage });
    const turn = await provider.complete({ model: MODEL, messages: [] });
    assert.deepEqual(turn.usage, {
      inputUncachedTokens: 0,
      inputCacheWriteTokens: 0,
      inputCacheReadTokens: 0,
      outputTokens: 0,
      estimated: true,
      billingModelId: MODEL,
    });
  });
}

test("Antwort: ohne Antwort und ohne Inhaltsliste gibt es keinen Text und keine Werkzeugaufrufe", async () => {
  for (const resp of [undefined, {}, { content: "kein Array" }]) {
    const { provider } = providerReturning(resp);
    const turn = await provider.complete({ model: MODEL, messages: [] });
    assert.equal(turn.text, "");
    assert.deepEqual(turn.toolCalls, []);
  }
});

test("Antwort: eine frueher gemerkte Antwort ohne Inhaltsliste wird mit leerem Inhalt zurueckgeschickt", async () => {
  const { provider, seen } = providerReturning({ content: [] });
  await provider.complete({
    model: MODEL,
    messages: [{ role: "assistant", providerTurn: {} }],
  });
  assert.deepEqual(seen[0].messages, [{ role: "assistant", content: [] }]);
});
