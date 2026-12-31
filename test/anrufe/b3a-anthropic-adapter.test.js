import { test } from "node:test";
import assert from "node:assert/strict";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { providerTurnMessage, toolResultsMessage } from "../../src/elevenlabs/llm/messages.ts";
import { LLM_TOOL_CHOICE } from "../../src/elevenlabs/llm/tool-choice.ts";

const MODEL = "claude-haiku-4-5";
const SNAPSHOT_MODEL = "claude-haiku-4-5-20260101";

const text = (value) => ({ type: "text", text: value });
const toolUse = (id, name, input) => ({ type: "tool_use", id, name, ...(input ? { input } : {}) });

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

const turnOf = (resp, model = MODEL) =>
  providerReturning(resp).provider.complete({ model, messages: [] });

test("B3A-1: zwei Textbloecke werden mit EINEM Fugen-Leerzeichen verbunden und getrimmt", async () => {
  const turn = await turnOf({ content: [text("  Erster Block."), text("Zweiter Block.  ")] });
  assert.equal(turn.text, "Erster Block. Zweiter Block.");
});

test("B3A-2: tool_use-Bloecke werden zu {id,name,input} in Reihenfolge; fehlendes input wird {}", async () => {
  const turn = await turnOf({
    content: [
      text("Moment."),
      toolUse("tu_a", "take_message", { message: "Notiz" }),
      toolUse("tu_b", "end_call"),
    ],
  });
  assert.deepEqual(turn.toolCalls, [
    { id: "tu_a", name: "take_message", input: { message: "Notiz" } },
    { id: "tu_b", name: "end_call", input: {} },
  ]);
});

test("B3A-3: alle vier Token-Sorten werden gemeldet -> vollstaendige LlmTokenUsage, estimated:false", async () => {
  const turn = await turnOf({
    content: [],
    usage: {
      input_tokens: 5,
      cache_creation_input_tokens: 20,
      cache_read_input_tokens: 100,
      output_tokens: 7,
    },
  });
  assert.deepEqual(turn.usage, {
    inputUncachedTokens: 5,
    inputCacheWriteTokens: 20,
    inputCacheReadTokens: 100,
    outputTokens: 7,
    estimated: false,
    billingModelId: MODEL,
  });
});

test("B3A-4: fehlende Cache-Felder sind 0 ('keine Token dieser Preisklasse'), nicht 'unbekannt'", async () => {
  const turn = await turnOf({ content: [], usage: { input_tokens: 5, output_tokens: 7 } });
  assert.equal(turn.usage.inputCacheWriteTokens, 0);
  assert.equal(turn.usage.inputCacheReadTokens, 0);
  assert.equal(turn.usage.estimated, false);
});

test("B3A-6: billingModelId ist die ANGEFORDERTE ID, nicht die geantwortete Snapshot-ID", async () => {
  const turn = await turnOf({
    content: [],
    model: SNAPSHOT_MODEL,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  assert.equal(turn.usage.billingModelId, MODEL);
});

test("B3A-7: die Antwort des Anbieters geht mit Text und Werkzeugaufruf unveraendert in die naechste Anfrage", async () => {
  const { provider, seen } = providerReturning({ content: [text("Ich notiere."), toolUse("tu_a", "take_message", { message: "Notiz" })] });
  const turn = await provider.complete({ model: MODEL, messages: [] });
  await provider.complete({ model: MODEL, messages: [providerTurnMessage(turn.providerTurn)] });
  assert.deepEqual(seen[1].messages, [
    { role: "assistant", content: [{ type: "text", text: "Ich notiere." }, { type: "tool_use", id: "tu_a", name: "take_message", input: { message: "Notiz" } }] },
  ]);
});

test("B3A-7: der Endegrund des Anbieters kommt an, ohne Endegrund ist er null", async () => {
  assert.equal((await turnOf({ content: [text("ok")], stop_reason: "end_turn" })).stopReason, "end_turn");
  assert.equal((await turnOf({ content: [] })).stopReason, null);
});

test("B3A-8: die zwei neutralen Nachrichtenformen werden in Anthropic-Form uebersetzt", async () => {
  const providerTurn = { content: [toolUse("tu_a", "take_message", { message: "Notiz" })] };
  const { provider, seen } = providerReturning({ content: [] });
  await provider.complete({
    model: MODEL,
    messages: [
      { role: "user", content: "Guten Tag" },
      providerTurnMessage(providerTurn),
      toolResultsMessage([
        { toolCallId: "tu_a", text: "Nachricht ist notiert." },
        { toolCallId: "tu_b", text: "OK" },
      ]),
    ],
  });
  assert.deepEqual(seen[0].messages, [
    { role: "user", content: "Guten Tag" },
    { role: "assistant", content: providerTurn.content },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "tu_a", content: "Nachricht ist notiert." },
        { type: "tool_result", tool_use_id: "tu_b", content: "OK" },
      ],
    },
  ]);
});

test("B3A-9: alle Werte der Anfrage kommen richtig an, auch wenn messages nicht letztes Feld ist", async () => {
  const { provider, seen } = providerReturning({ content: [] });
  const messages = [{ role: "user", content: "Hallo" }];
  await provider.complete({
    model: MODEL,
    maxTokens: 300,
    system: "s",
    messages,
    tools: [{ name: "a", description: "d", parameters: { type: "object" } }],
    toolChoice: LLM_TOOL_CHOICE.REQUIRED,
  });
  const { model, max_tokens: grenze, system, messages: gesendet, tools, tool_choice: wahl } = seen[0];
  assert.deepEqual(
    { model, grenze, system, gesendet, tools, wahl },
    {
      model: MODEL,
      grenze: 300,
      system: "s",
      gesendet: messages,
      tools: [{ name: "a", description: "d", input_schema: { type: "object" } }],
      wahl: { type: "any" },
    },
  );
});
