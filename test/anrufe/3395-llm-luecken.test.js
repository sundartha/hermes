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
    [{ status: 429 }, true],
    [{ status: "503", code: "EPIPE" }, true],
    [{ status: 404, code: "ECONNRESET" }, false],
    [{ status: 400, message: "Premature close" }, false],
    [{ message: "Premature close" }, true],
    [{ message: "premature close" }, false],
    [{ cause: { cause: { code: "EPIPE" } } }, true],
    [selbst, false],
    [{ cause: undefined }, false],
    [undefined, false],
    ["ECONNRESET", false],
    [503, false],
    [{ cause: 503 }, false],
  ];
  for (const [err, erwartet] of faelle)
    assert.equal(isTransient(err), erwartet, String(err?.code ?? err?.status ?? err?.message));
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

const mitAufrufen = (toolCalls) => sendet(ok({ content: "x", tool_calls: toolCalls })).provider.complete(roh);

test("OpenAI-kompatibel: Ein Werkzeugaufruf ohne Argumente kommt mit leeren Argumenten an", async () => {
  const { toolCalls } = await mitAufrufen([
    { id: "c1", function: { name: "a", arguments: null } },
    { id: "c2", function: { name: "b" } },
    { id: "c3", function: { name: "c", arguments: "   " } },
  ]);
  assert.deepEqual(toolCalls.map(({ input }) => input), [{}, {}, {}]);
});

for (const { fall, werkzeug } of [
  { fall: "mit leerem Namen", werkzeug: { name: "", arguments: "{}" } },
  { fall: "ohne Namen", werkzeug: { arguments: "{}" } },
])
  test(`OpenAI-kompatibel: Ein Werkzeugaufruf ${fall} ist ein Fehler, der den Aufruf nennt`, async () => {
    await assert.rejects(() => mitAufrufen([{ id: "c9", function: werkzeug }]), /ohne Namen \(Aufruf c9\)/);
  });

test("OpenAI-kompatibel: Eine Antwort ohne lesbaren Text und ohne Werkzeugliste gilt als leere Antwort", async () => {
  const { text, toolCalls, providerTurn, stopReason } = await sendet(ok({ content: 5, tool_calls: "kaputt" })).provider.complete(roh);
  assert.deepEqual(
    { text, toolCalls, providerTurn, stopReason },
    { text: "", toolCalls: [], providerTurn: { role: "assistant", content: "" }, stopReason: null },
  );
});

test("OpenAI-kompatibel: Eine Antwort bringt ihren Text und den Grund, warum sie endete", async () => {
  const { providerTurn, stopReason } = await sendet(ok({ content: "Hi" }, { finish_reason: "length" })).provider.complete(roh);
  assert.deepEqual({ providerTurn, stopReason }, { providerTurn: { role: "assistant", content: "Hi" }, stopReason: "length" });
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
