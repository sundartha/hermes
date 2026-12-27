import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { makeTransientClassifier } from "../../src/elevenlabs/llm/transient-errors.ts";
import { makeConfigOverrides } from "../helpers.js";
import { LLM_LUECKEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const MODEL = "deepseek-v4-pro";
const KEY = LLM_LUECKEN_SCHLUESSEL;
const isTransient = makeTransientClassifier();

test("3395-1: Transient-Tabelle - jeder Transportcode, Statusgrenzen, Ursachenkette ohne Endlosschleife", () => {
  for (const code of [
    "ERR_STREAM_PREMATURE_CLOSE",
    "UND_ERR_SOCKET",
    "ECONNRESET",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EPIPE",
  ])
    assert.equal(isTransient({ code }), true, code);
  const selbst = {};
  selbst.cause = selbst;
  const faelle = [
    [{ code: "EACCES" }, false],
    [{ code: "" }, false],
    [{ status: 499 }, false],
    [{ status: 500 }, true],
    [{ status: 407 }, false],
    [{ status: 408 }, true],
    [{ status: "503", code: "EPIPE" }, true],
    [{ status: 404, code: "ECONNRESET" }, false],
    [{ status: 400, message: "Premature close" }, false],
    [{ message: "Premature close" }, true],
    [{ message: "premature close" }, false],
    [{ cause: { cause: { code: "EPIPE" } } }, true],
    [selbst, false],
    [{ cause: undefined }, false],
    [undefined, false],
  ];
  for (const [err, erwartet] of faelle)
    assert.equal(isTransient(err), erwartet, String(err?.code ?? err?.status ?? err?.message));
});

test("3395-2: Transient-Klassifizierer - Anbieter-Verbindungsfehler zaehlt nur, wenn der Anbieter ihn meldet", () => {
  const verbindung = { name: "Verbindung" };
  assert.equal(isTransient(verbindung), false);
  const mitAnbieter = makeTransientClassifier((err) => err === verbindung);
  assert.equal(mitAnbieter(verbindung), true);
  assert.equal(mitAnbieter({ name: "andere" }), false);
});

function sendet(antwort) {
  const gesehen = [];
  const provider = withConfigOverrides({ ...OPENAI_KOMPATIBEL, llmApiKey: KEY }, () =>
    createLlmProvider({
      chatCompletionsFetch: (url, init) => {
        gesehen.push({ url, init });
        return Promise.resolve(antwort);
      },
    }),
  );
  return { provider, gesehen };
}

const ok = (message, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message, ...extra }] }),
  text: async () => "",
});
const roh = { model: MODEL, system: "S", messages: [] };

test("3395-5: OpenAI-kompatibel - eingestellte Adresse, Methode und Kopfzeilen", async () => {
  const eingestellt = sendet(ok({ content: "a" }));
  await eingestellt.provider.complete(roh);
  const [angefragt] = eingestellt.gesehen;
  assert.equal(angefragt.url, "https://anbieter.test/v1/chat/completions");
  assert.equal(angefragt.init.method, "POST");
  assert.deepEqual(angefragt.init.headers, {
    authorization: `Bearer ${KEY}`,
    "content-type": "application/json",
  });
});

test("3395-6: OpenAI-kompatibel - Werkzeug-Argumente null/fehlend sind leer, Name fehlt oder ist leer wirft, Antwortform ohne Text/Liste", async () => {
  const mitAufrufen = async (toolCalls) =>
    sendet(ok({ content: "x", tool_calls: toolCalls })).provider.complete(roh);
  const leer = await mitAufrufen([
    { id: "c1", function: { name: "a", arguments: null } },
    { id: "c2", function: { name: "b" } },
    { id: "c3", function: { name: "c", arguments: "   " } },
  ]);
  assert.deepEqual(
    leer.toolCalls.map((c) => c.input),
    [{}, {}, {}],
  );
  await assert.rejects(
    () => mitAufrufen([{ id: "c9", function: { name: "", arguments: "{}" } }]),
    /ohne Namen \(Aufruf c9\)/,
  );
  await assert.rejects(
    () => mitAufrufen([{ id: "c8", function: { arguments: "{}" } }]),
    /ohne Namen \(Aufruf c8\)/,
  );
  const form = await sendet(ok({ content: 5, tool_calls: "kaputt" })).provider.complete(roh);
  assert.equal(form.text, "");
  assert.deepEqual(form.toolCalls, []);
  assert.deepEqual(form.providerTurn, { role: "assistant", content: "" });
  assert.equal(form.stopReason, null);
  const einfach = await sendet(
    ok({ content: "Hi" }, { finish_reason: "length" }),
  ).provider.complete(roh);
  assert.deepEqual(einfach.providerTurn, { role: "assistant", content: "Hi" });
  assert.equal(einfach.stopReason, "length");
});

test("3395-7: OpenAI-kompatibel - Verbrauch ohne Cache-Zahlen schaetzt aus prompt_tokens oder hit+miss; Unzahlen zaehlen 0", async () => {
  const verbrauch = async (usage) =>
    (
      await sendet({
        ...ok({ content: "" }),
        json: async () => ({ choices: [{ message: {} }], usage }),
      }).provider.complete(roh)
    ).usage;
  assert.deepEqual(await verbrauch({ prompt_tokens: 50, completion_tokens: 7 }), {
    inputUncachedTokens: 50,
    inputCacheWriteTokens: 0,
    inputCacheReadTokens: 0,
    outputTokens: 7,
    estimated: true,
    billingModelId: MODEL,
  });
  assert.equal(
    (await verbrauch({ prompt_cache_hit_tokens: 30, prompt_cache_miss_tokens: 12 }))
      .inputUncachedTokens,
    42,
  );
  assert.equal((await verbrauch({ prompt_cache_hit_tokens: 30 })).inputUncachedTokens, 30);
  assert.equal((await verbrauch({ prompt_cache_miss_tokens: 12 })).inputUncachedTokens, 12);
  const unzahl = await verbrauch({ prompt_tokens: "50", completion_tokens: "7" });
  assert.equal(unzahl.inputUncachedTokens, 0);
  assert.equal(unzahl.outputTokens, 0);
  assert.equal(
    (
      await verbrauch({
        prompt_tokens: 10,
        prompt_cache_hit_tokens: 4,
        prompt_cache_miss_tokens: 6,
        completion_tokens: 0,
      })
    ).estimated,
    false,
    "completion_tokens 0 ist eine gemeldete Zahl",
  );
});

test("3395-8: OpenAI-kompatibel - Fehlerantwort - Text gekuerzt auf 200 Zeichen, ohne Anbieter-Text nur Status, unlesbarer Body ebenso", async () => {
  const fehler = async (res) => {
    const err = await sendet(res)
      .provider.complete(roh)
      .catch((e) => e);
    assert.equal(err.status, res.status);
    return err.message;
  };
  const lang = "x".repeat(250);
  const kurz = async (error) =>
    fehler({ ok: false, status: 503, text: async () => JSON.stringify({ error }) });
  assert.equal(await kurz({ message: lang }), `OpenAI-kompatibler Anbieter: HTTP 503 - ${"x".repeat(200)}`);
  assert.equal(await kurz({ message: "" }), "OpenAI-kompatibler Anbieter: HTTP 503");
  assert.equal(await kurz({ message: 42 }), "OpenAI-kompatibler Anbieter: HTTP 503");
  assert.equal(
    await fehler({ ok: false, status: 502, text: async () => "<html>" }),
    "OpenAI-kompatibler Anbieter: HTTP 502",
  );
  assert.equal(
    await fehler({ ok: false, status: 500, text: () => Promise.reject(new Error("abgebrochen")) }),
    "OpenAI-kompatibler Anbieter: HTTP 500",
  );
  const zuVieleAnfragen = await sendet({ ok: false, status: 429, text: async () => "{}" })
    .provider.complete(roh)
    .catch((e) => e);
  assert.equal(zuVieleAnfragen.status, 429);
});
