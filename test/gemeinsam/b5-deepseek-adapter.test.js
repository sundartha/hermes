import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { activeLlmErrors, createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { providerTurnMessage, toolResultsMessage } from "../../src/elevenlabs/llm/messages.ts";
import { LLM_TOOL_CHOICE, forcedTool } from "../../src/elevenlabs/llm/tool-choice.ts";
import { makeConfigOverrides } from "../helpers.js";
import { LLM_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { OPENAI_KOMPATIBEL } from "./openai-anbieter.js";

const MODEL = "deepseek-v4-pro";
const ANSWERED_MODEL = "deepseek-v4-pro-0807";
const API_KEY = LLM_SCHLUESSEL_BEISPIEL;

Object.assign(config.llm, OPENAI_KOMPATIBEL);
const { withConfig } = makeConfigOverrides(config);

const TAKE_MESSAGE_TOOL = {
  name: "take_message",
  description: "Nimmt eine Nachricht auf.",
  parameters: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"] },
};

const FOREIGN_SERVER_TOOL = { type: "web_search_20250305", name: "web_search", max_uses: 3 };

function jsonResponse(payload, status = 200) {
  const raw = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => raw,
  };
}

function providerReturning(response, options = {}) {
  const seen = [];
  const provider = createLlmProvider({
    ...options,
    chatCompletionsFetch: (url, init) => {
      seen.push({ url, init });
      return Promise.resolve(response);
    },
  });
  return { provider, seen };
}

const sentBody = (seen) => JSON.parse(seen[0].init.body);

function chatResponse({ content = "", toolCalls, usage, finishReason = "stop" } = {}) {
  const message = { role: "assistant", content };
  if (toolCalls) message.tool_calls = toolCalls;
  return {
    model: ANSWERED_MODEL,
    choices: [{ message, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
}

const rawToolCall = (id, name, args) => ({
  id,
  type: "function",
  function: { name, arguments: args },
});

const usageOf = (hit, miss, completion, prompt = hit + miss) => ({
  prompt_tokens: prompt,
  prompt_cache_hit_tokens: hit,
  prompt_cache_miss_tokens: miss,
  completion_tokens: completion,
});

const completeWith = (response, request) => providerReturning(response).provider.complete(request);

test("B5-1: Anfrage-Form - system wird ERSTE Nachricht, maxTokens/tools uebersetzt", async () => {
  const { provider, seen } = providerReturning(jsonResponse(chatResponse()));
  await provider.complete({
    model: MODEL,
    messages: [{ role: "user", content: "Hallo" }],
    system: "Du bist Hermes.",
    maxTokens: 128,
    tools: [TAKE_MESSAGE_TOOL],
  });
  const body = sentBody(seen);
  assert.equal(body.max_tokens, 128);
  assert.deepEqual(body.messages, [
    { role: "system", content: "Du bist Hermes." },
    { role: "user", content: "Hallo" },
  ]);
  assert.deepEqual(body.tools, [
    {
      type: "function",
      function: {
        name: "take_message",
        description: "Nimmt eine Nachricht auf.",
        parameters: TAKE_MESSAGE_TOOL.parameters,
      },
    },
  ]);
  assert.equal("maxTokens" in body, false);
});

const ANFRAGE_MIT_WERKZEUG = {
  model: MODEL,
  maxTokens: 128,
  messages: [{ role: "user", content: "Hallo" }],
  tools: [TAKE_MESSAGE_TOOL],
  toolChoice: forcedTool("take_message"),
};

const KOERPER_OHNE_ZUSATZFELDER = {
  model: MODEL,
  max_tokens: 128,
  messages: [{ role: "user", content: "Hallo" }],
  tools: [{ type: "function", function: TAKE_MESSAGE_TOOL }],
  tool_choice: { type: "function", function: { name: "take_message" } },
};

for (const [fall, zusatzfelder, erwartet] of [
  ["Ohne LLM_EXTRA_BODY enthält die Anfrage nur Felder, die jeder Anbieter kennt", {}, KOERPER_OHNE_ZUSATZFELDER],
  [
    "Ein Feld aus LLM_EXTRA_BODY steht zusätzlich in der Anfrage",
    { thinking: { type: "disabled" } },
    { ...KOERPER_OHNE_ZUSATZFELDER, thinking: { type: "disabled" } },
  ],
  [
    "LLM_EXTRA_BODY überschreibt kein Feld, das Hermes selbst setzt",
    { model: "anderes", messages: [], top_p: 0.5 },
    { ...KOERPER_OHNE_ZUSATZFELDER, top_p: 0.5 },
  ],
]) {
  test(fall, async () => {
    await withConfig("llmExtraBody", zusatzfelder, async () => {
      const { provider, seen } = providerReturning(jsonResponse(chatResponse()));
      await provider.complete(ANFRAGE_MIT_WERKZEUG);
      assert.deepEqual(sentBody(seen), erwartet);
    });
  });
}

test("B5-2: cachePrefix erreicht den Draht NICHT; unbekannte Schluessel gehen unveraendert durch", async () => {
  const { provider, seen } = providerReturning(jsonResponse(chatResponse()));
  await provider.complete({
    model: MODEL,
    system: "S",
    messages: [],
    cachePrefix: true,
    temperature: 0.4,
  });
  const body = sentBody(seen);
  assert.equal("cachePrefix" in body, false, "cachePrefix ist ein Hinweis an den Adapter");
  assert.equal(body.temperature, 0.4);
  assert.equal(body.model, MODEL);
});

test("B5-3: toolChoice dreiwertig - auto/required/benannt; unbekannter Wert wirft benannt", async () => {
  const choiceOnWire = async (toolChoice) => {
    const { provider, seen } = providerReturning(jsonResponse(chatResponse()));
    await provider.complete({ model: MODEL, system: "S", messages: [], toolChoice });
    return sentBody(seen).tool_choice;
  };
  assert.equal(await choiceOnWire(LLM_TOOL_CHOICE.AUTO), "auto");
  assert.equal(await choiceOnWire(LLM_TOOL_CHOICE.REQUIRED), "required");
  assert.deepEqual(await choiceOnWire(forcedTool("take_message")), {
    type: "function",
    function: { name: "take_message" },
  });
  const { provider } = providerReturning(jsonResponse(chatResponse()));
  await assert.rejects(
    () => provider.complete({ model: MODEL, system: "S", messages: [], toolChoice: "irgendwas" }),
    /OpenAI-kompatibler Anbieter: unbekannte Werkzeugwahl/,
  );
});

test("B5-4: neutrale Nachrichtenformen - providerTurn 1:1, ZWEI Ergebnisse werden ZWEI tool-Nachrichten", async () => {
  const previousTurn = { role: "assistant", content: "Moment.", tool_calls: [rawToolCall("c1", "take_message", "{}")] };
  const { provider, seen } = providerReturning(jsonResponse(chatResponse()));
  await provider.complete({
    model: MODEL,
    system: "S",
    messages: [
      { role: "user", content: "Hallo" },
      providerTurnMessage(previousTurn),
      toolResultsMessage([
        { toolCallId: "c1", text: "notiert" },
        { toolCallId: "c2", text: "beendet" },
      ]),
    ],
  });
  assert.deepEqual(sentBody(seen).messages, [
    { role: "system", content: "S" },
    { role: "user", content: "Hallo" },
    previousTurn,
    { role: "tool", tool_call_id: "c1", content: "notiert" },
    { role: "tool", tool_call_id: "c2", content: "beendet" },
  ]);
});

test("B5-14: Werkzeug OHNE parameters (fremdes Serverwerkzeug) wird benannt abgelehnt, nicht still verworfen", async () => {
  const { provider } = providerReturning(jsonResponse(chatResponse()));
  await assert.rejects(
    () =>
      provider.complete({
        model: MODEL,
        system: "S",
        messages: [],
        tools: [TAKE_MESSAGE_TOOL, FOREIGN_SERVER_TOOL],
      }),
    (err) =>
      /OpenAI-kompatibler Anbieter: Werkzeug 'web_search' ohne parameters/.test(err.message) &&
      !/take_message/.test(err.message),
  );
});

test("B5-5: tool_calls - arguments-JSON-String wird Objekt, leerer String wird die leere Menge", async () => {
  const turn = await completeWith(
    jsonResponse(
      chatResponse({
        content: "Gerne.",
        toolCalls: [
          rawToolCall("c1", "take_message", '{"msg":"Rueckruf erbeten"}'),
          rawToolCall("c2", "end_call", ""),
        ],
        finishReason: "tool_calls",
      }),
    ),
    { model: MODEL, system: "S", messages: [] },
  );
  assert.deepEqual(turn.toolCalls, [
    { id: "c1", name: "take_message", input: { msg: "Rueckruf erbeten" } },
    { id: "c2", name: "end_call", input: {} },
  ]);
  assert.equal(turn.text, "Gerne.");
  assert.equal(turn.stopReason, "tool_calls");
});

for (const [form, argumente] of [
  ["JSON-Text", '{"texte":{}}'],
  ["Objekt", { texte: {} }],
]) {
  test(`Werkzeug-Argumente kommen an, wenn der Anbieter sie als ${form} schickt`, async () => {
    const turn = await completeWith(
      jsonResponse(chatResponse({ toolCalls: [rawToolCall("c1", "uebersetzung", argumente)], finishReason: "tool_calls" })),
      { model: MODEL, system: "S", messages: [] },
    );
    assert.deepEqual(turn.toolCalls, [{ id: "c1", name: "uebersetzung", input: { texte: {} } }]);
  });
}

test("B5-6: W2 - nicht-leere, unparsebare arguments werden abgelehnt; die Meldung nennt das Werkzeug, NIE die Argumente", async () => {
  const secretArguments = '{"msg":"Frau Berger, Kontonummer 12345"';
  await assert.rejects(
    () =>
      completeWith(
        jsonResponse(
          chatResponse({
            toolCalls: [rawToolCall("c1", "take_message", secretArguments)],
            finishReason: "tool_calls",
          }),
        ),
        { model: MODEL, system: "S", messages: [] },
      ),
    (err) => {
      assert.match(err.message, /take_message/);
      assert.match(err.message, /c1/);
      assert.equal(
        err.message.includes("Kontonummer"),
        false,
        "der Argument-String traegt Anrufer-Inhalte und darf nie in einer Meldung stehen",
      );
      assert.equal(err.message.includes(secretArguments), false);
      assert.equal(err.status, undefined, "kein status -> isTransient false -> kein Retry");
      assert.equal(activeLlmErrors().isTransient(err), false);
      return true;
    },
  );
});

test("B5-7: W2-Rand - arguments parsen zu einem Nicht-Objekt -> derselbe fail-closed-Pfad", async () => {
  for (const raw of ['"5"', "[1]", "null", "5", "true", [1], 5]) {
    await assert.rejects(
      () =>
        completeWith(
          jsonResponse(
            chatResponse({ toolCalls: [rawToolCall("c1", "take_message", raw)], finishReason: "tool_calls" }),
          ),
          { model: MODEL, system: "S", messages: [] },
        ),
      /sind kein JSON-Objekt/,
      `arguments=${JSON.stringify(raw)} darf keinen LlmToolCall erzeugen`,
    );
  }
});

test("B5-8: Verbrauch - miss/hit/completion auf die vier Sorten, Schreib-Sorte 0, billingModelId = ANGEFORDERTE ID", async () => {
  const turn = await completeWith(
    jsonResponse(chatResponse({ usage: usageOf(960, 40, 17) })),
    { model: MODEL, system: "S", messages: [] },
  );
  assert.deepEqual(turn.usage, {
    inputUncachedTokens: 40,
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 960,
    outputTokens: 17,
    estimated: false,
    billingModelId: MODEL,
  });
  assert.notEqual(turn.usage.billingModelId, ANSWERED_MODEL);
});

test("B5-9: verletzte Vollstaendigkeits-Invariante (prompt_tokens != hit+miss) -> estimated:true, alles auf der ungecachten Sorte", async () => {
  const turn = await completeWith(
    jsonResponse(chatResponse({ usage: usageOf(960, 40, 17, 1200) })),
    { model: MODEL, system: "S", messages: [] },
  );
  assert.deepEqual(turn.usage, {
    inputUncachedTokens: 1200,
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: 17,
    estimated: true,
    billingModelId: MODEL,
  });
});

test("B5-10: usage fehlt ganz -> Nullen plus estimated:true (0 heisst nie 'unbekannt')", async () => {
  const turn = await completeWith(jsonResponse(chatResponse()), {
    model: MODEL,
    system: "S",
    messages: [],
  });
  assert.deepEqual(turn.usage, {
    inputUncachedTokens: 0,
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: 0,
    estimated: true,
    billingModelId: MODEL,
  });
});

test("B5-15: Fehlerklassifikation - Last-/Transportklasse transient, 4xx endgueltig", () => {
  for (const status of [408, 409, 429, 500, 503])
    assert.equal(activeLlmErrors().isTransient({ status }), true, `HTTP ${status} ist retrybar`);
  for (const status of [400, 401, 402, 403, 404, 422])
    assert.equal(activeLlmErrors().isTransient({ status }), false, `HTTP ${status} ist endgueltig`);
  assert.equal(activeLlmErrors().isTransient({ cause: { code: "ECONNRESET" } }), true);
  assert.equal(activeLlmErrors().isTransient({ code: "UND_ERR_SOCKET" }), true);
  assert.equal(activeLlmErrors().isTransient(null), false);
  assert.equal(activeLlmErrors().isTransient({ message: "irgendwas" }), false);
});

test("B5-16: Secret-Schutz - der Schluessel steht im authorization-Header und in KEINER Fehlermeldung", async () => {
  const { provider, seen } = providerReturning(
    jsonResponse({ error: { message: "Authentication Fails, Your api key is invalid" } }, 401),
  );
  await assert.rejects(
    () => provider.complete({ model: MODEL, system: "S", messages: [] }),
    (err) => {
      assert.equal(err.status, 401, "der Status traegt Retry- und Bezahl-Klassifikation");
      assert.match(err.message, /HTTP 401/);
      assert.match(err.message, /Authentication Fails/);
      assert.equal(err.message.includes(API_KEY), false, "nie der Schluessel");
      assert.equal(err.message.includes("messages"), false, "nie der gesendete Body");
      return true;
    },
  );
  assert.equal(seen[0].init.headers.authorization, `Bearer ${API_KEY}`);
});

for (const [fall, meldung, erwartet] of [
  ["am Ende der Meldung", `Incorrect API key provided: ${API_KEY}`, "Incorrect API key provided: ***"],
  ["über der Kürzungsgrenze von 200 Zeichen", `${"x".repeat(190)}${API_KEY}`, `${"x".repeat(190)}***`],
]) {
  test(`Wiederholt der Anbieter den Schlüssel ${fall}, steht in unserer Fehlermeldung nur ***`, async () => {
    const { provider } = providerReturning(jsonResponse({ error: { message: meldung } }, 401));
    await assert.rejects(() => provider.complete({ model: MODEL, system: "S", messages: [] }), {
      message: `OpenAI-kompatibler Anbieter: HTTP 401 - ${erwartet}`,
    });
  });
}
