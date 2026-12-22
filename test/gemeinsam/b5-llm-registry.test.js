import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { activeLlmErrors, createLlmProvider } from "../../src/llm/registry.ts";
import { anthropicErrors } from "../../src/llm/adapters/anthropic.ts";
import { deepseekErrors } from "../../src/llm/adapters/deepseek.ts";
import { LLM_PROVIDER } from "../../src/begriffe/llm-provider.ts";
import { MODEL_PRICE_RATE_FIELDS } from "../../src/begriffe/abrechnung.ts";
import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const { withConfig, withConfigOverrides } = makeConfigOverrides(config);

const DEEPSEEK_MODEL = "deepseek-v4-pro";
const TEST_DEEPSEEK_KEY = "sk-b5-registry-dummy";
const ANTHROPIC_SENTINEL_KEY = "sk-ant-b5-darf-nicht-rausgehen";

test("B5-R1: Default -> der Anthropic-Adapter (seine Fehler-Klassifikation, ohne Client-Bau)", () => {
  assert.equal(config.llm.llmProvider, LLM_PROVIDER.ANTHROPIC);
  assert.equal(activeLlmErrors(), anthropicErrors);
  assert.equal(createLlmProvider().errors, anthropicErrors);
});

test("B5-R2: llmProvider=deepseek -> der DeepSeek-Adapter, und er traegt den DEEPSEEK-Schluessel auf den Draht", async () => {
  await withConfigOverrides(
    {
      llmProvider: LLM_PROVIDER.DEEPSEEK,
      deepseekApiKey: TEST_DEEPSEEK_KEY,
      anthropicApiKey: ANTHROPIC_SENTINEL_KEY,
    },
    async () => {
      assert.equal(activeLlmErrors(), deepseekErrors);
      const seen = [];
      const provider = createLlmProvider({
        chatCompletionsFetch: (url, init) => {
          seen.push({ url, init });
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
            text: async () => "",
          });
        },
      });
      assert.equal(provider.errors, deepseekErrors);
      const turn = await provider.complete({ model: DEEPSEEK_MODEL, system: "S", messages: [] });
      assert.equal(turn.text, "ok");
      assert.equal(seen.length, 1, "der injizierte Transport wurde tatsaechlich benutzt");
      assert.equal(seen[0].init.headers.authorization, `Bearer ${TEST_DEEPSEEK_KEY}`);
      assert.equal(
        seen[0].init.headers.authorization.includes(ANTHROPIC_SENTINEL_KEY),
        false,
        "der Anthropic-Schluessel darf nie an den Fremdanbieter gehen",
      );
    },
  );
});

test("B5-R3: unbekannter Wert wirft benannt und nennt die gueltige Menge - auch __proto__ (kein Prototyp-Treffer)", async () => {
  for (const bogus of ["deepsek", "", "__proto__", "constructor"]) {
    await withConfig("llmProvider", bogus, () => {
      assert.throws(
        () => createLlmProvider(),
        (err) => {
          assert.match(err.message, /nicht unterstuetzt/);
          assert.match(err.message, /anthropic\|deepseek/);
          return true;
        },
        `LLM_PROVIDER='${bogus}' darf keinen Adapter liefern`,
      );
      assert.throws(() => activeLlmErrors(), /nicht unterstuetzt/);
    });
  }
});

test("B5-P1: das punktweise Maximum ueber ALLE Staffeln ist je Rate identisch zum Maximum ueber die Anthropic-Staffeln allein", () => {
  const prices = config.llm.modelPricesUsd;
  const ids = Object.keys(prices);
  const deepseekIds = ids.filter((id) => id.startsWith("deepseek-"));
  assert.ok(deepseekIds.length > 0, "ohne Fremdanbieter-Staffel prueft dieser Test nichts");
  const pointwiseMax = (selected) =>
    MODEL_PRICE_RATE_FIELDS.map((field) =>
      selected.reduce((max, id) => (prices[id][field] > max ? prices[id][field] : max), 0),
    );
  assert.deepEqual(
    pointwiseMax(ids),
    pointwiseMax(ids.filter((id) => !id.startsWith("deepseek-"))),
    "waere eine DeepSeek-Rate die teuerste, buchte jedes unbekannte Modell ab sofort teurer (worstCasePrice)",
  );
});

test("B5-R4: ein vertipptes LLM_PROVIDER verweigert den Boot mit genanntem Wert - kein stiller Fallback", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { LLM_PROVIDER: "deepsek" } });
  assert.equal(code, 1);
  assert.match(output, /Boot wird verweigert/);
  assert.match(output, /LLM_PROVIDER="deepsek" ist unbekannt/);
  assert.equal(/Gateway laeuft/.test(output), false, "kein Start trotz Fatal-Befund");
});

test("B5-R5: Gegenprobe - mit gueltigem LLM_PROVIDER startet derselbe Dienst (sonst belegt R4 nur, dass nie etwas startet)", async () => {
  const srv = await starteHermesAufPglite({ env: { LLM_PROVIDER: "anthropic" } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
  } finally {
    await srv.stop();
  }
});

test("B5-R6: LLM_PROVIDER=deepseek ohne DEEPSEEK_API_KEY verweigert den Boot benannt", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "" },
  });
  assert.equal(code, 1);
  assert.match(output, /DEEPSEEK_API_KEY \(weil LLM_PROVIDER\/LLM_PROVIDER_FALLBACK=deepseek\)/);
});

test("B5-R7: der Beweis der Phase - Anbieterwechsel ist eine reine Env-Operation, der Dienst startet und hat Preise", async () => {
  const srv = await starteHermesAufPglite({
    env: {
      LLM_PROVIDER: "deepseek",
      DEEPSEEK_API_KEY: TEST_DEEPSEEK_KEY,
      CLAUDE_MODEL: DEEPSEEK_MODEL,
      PRECALL_BRIEFING_MODEL: DEEPSEEK_MODEL,
    },
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.equal(
      /ohne Preis in modelPricesUsd/.test(srv.stdout),
      false,
      "ein DeepSeek-Modell ohne Preisstaffel braeche den Boot ab (assertPricedModels)",
    );
  } finally {
    await srv.stop();
  }
});

const { latchBillingBlockedProvider } = await import("../../src/llm/registry.ts");
const { default: AnthropicSdk } = await import("@anthropic-ai/sdk");

const LATCH_FRIST_MS = 60_000;
const JETZT_MS = 5_000_000;

function anthropicStrom(text) {
  return () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: "content_block_start", content_block: { type: "text" } };
      yield { type: "content_block_delta", delta: { type: "text_delta", text } };
    },
    async finalMessage() {
      return { content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } };
    },
  });
}

function deepseekStrom(text) {
  const bytes = new TextEncoder().encode(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\n`,
  );
  return () => {
    let gelesen = false;
    return Promise.resolve({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (gelesen) return { value: undefined, done: true };
            gelesen = true;
            return { value: bytes, done: false };
          },
        }),
      },
    });
  };
}

test("B5-R8: Latch-Anbieter - Strom, Transient- und Abrechnungsfehler kommen vom gueltigen Adapter, nach dem Latch vom Ausweich-Adapter", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
  const ueberschreibt = (werte, fn) =>
    Object.entries(werte).reduceRight((innen, [key, wert]) => () => withConfig(key, wert, innen), fn)();
  await ueberschreibt(
    {
      llmProvider: LLM_PROVIDER.ANTHROPIC,
      llmProviderFallback: LLM_PROVIDER.DEEPSEEK,
      llmBillingLatchCooldownMs: LATCH_FRIST_MS,
      anthropicApiKey: ANTHROPIC_SENTINEL_KEY,
      deepseekApiKey: TEST_DEEPSEEK_KEY,
    },
    async () => {
      const provider = createLlmProvider({
        messagesStream: anthropicStrom("primaer"),
        chatCompletionsFetch: deepseekStrom("ausweich"),
      });
      const verbindung = new AnthropicSdk.APIConnectionError({ message: "connection failed" });
      const abrechnung = { type: "billing_error" };
      const vorher = [];
      const senke = (gepusht) => ({ pushText: (t) => gepusht.push(t), toolUseStarted() {} });
      const turnVorher = await provider.completeStream({ model: DEEPSEEK_MODEL, system: "S", messages: [] }, senke(vorher));
      assert.equal(turnVorher.text, "primaer");
      assert.deepEqual(vorher, ["primaer"]);
      assert.equal(provider.errors.isTransient(verbindung), true);
      assert.equal(provider.errors.isBillingError(abrechnung), true);

      assert.equal(latchBillingBlockedProvider(JETZT_MS).nextProvider, LLM_PROVIDER.DEEPSEEK);

      const nachher = [];
      const turnNachher = await provider.completeStream({ model: DEEPSEEK_MODEL, system: "S", messages: [] }, senke(nachher));
      assert.equal(turnNachher.text, "ausweich");
      assert.deepEqual(nachher, ["ausweich"]);
      assert.equal(provider.errors.isTransient(verbindung), false);
      assert.equal(provider.errors.isTransient({ status: 503 }), true);
      assert.equal(provider.errors.isBillingError(abrechnung), false);
    },
  );
});
