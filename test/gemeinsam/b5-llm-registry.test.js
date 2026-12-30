import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../src/config.ts";
import { activeLlmErrors, createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { LLM_PROVIDER } from "../../src/begriffe/llm-provider.ts";
import { MODEL_PRICE_RATE_FIELDS } from "../../src/begriffe/abrechnung.ts";
import { makeConfigOverrides } from "../helpers.js";
import { rohwerteLlm } from "../../src/konfiguration/rohwerte-llm.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { LLM_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { OPENAI_KOMPATIBEL } from "./openai-anbieter.js";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const { withConfig, withConfigOverrides } = makeConfigOverrides(config);

const DEEPSEEK_MODEL = "deepseek-v4-pro";
const ANTHROPIC_SENTINEL_KEY = "sk-ant-b5-darf-nicht-rausgehen";

const verbindungsfehlerDesAnthropicSdk = () => new Anthropic.APIConnectionError({ message: "connection failed" });

test("B5-R1: ohne LLM_PROVIDER geht die Anfrage mit dem Anthropic-Schluessel an Anthropic", async (t) => {
  assert.equal(config.llm.llmProvider, LLM_PROVIDER.ANTHROPIC);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    return Response.json({ content: [{ type: "text", text: "ok" }] });
  });
  await withConfigOverrides(
    { llmApiKey: LLM_SCHLUESSEL_BEISPIEL, anthropicApiKey: ANTHROPIC_SENTINEL_KEY },
    async () => {
      const provider = createLlmProvider();
      const turn = await provider.complete({ model: "claude-haiku-4-5", maxTokens: 16, messages: [] });
      assert.equal(turn.text, "ok");
      assert.equal(provider.errors.isTransient(verbindungsfehlerDesAnthropicSdk()), true);
    },
  );
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0].url).hostname, "api.anthropic.com");
  assert.equal(seen[0].headers.get("x-api-key"), ANTHROPIC_SENTINEL_KEY);
  assert.equal(
    JSON.stringify([...seen[0].headers]).includes(LLM_SCHLUESSEL_BEISPIEL),
    false,
    "LLM_API_KEY darf nie an Anthropic gehen",
  );
  assert.equal(activeLlmErrors().isTransient(verbindungsfehlerDesAnthropicSdk()), true);
});

test("B5-R2: mit openai-kompatibel geht die Anfrage mit LLM_API_KEY an LLM_BASE_URL, nie mit dem Anthropic-Schluessel", async () => {
  await withConfigOverrides(
    {
      ...OPENAI_KOMPATIBEL,
      anthropicApiKey: ANTHROPIC_SENTINEL_KEY,
    },
    async () => {
      assert.equal(activeLlmErrors().isTransient(verbindungsfehlerDesAnthropicSdk()), false);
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
      assert.equal(provider.errors.isTransient(verbindungsfehlerDesAnthropicSdk()), false);
      const turn = await provider.complete({ model: DEEPSEEK_MODEL, system: "S", messages: [] });
      assert.equal(turn.text, "ok");
      assert.equal(seen.length, 1, "der injizierte Transport wurde tatsaechlich benutzt");
      assert.equal(new URL(seen[0].url).hostname, "anbieter.test");
      assert.equal(seen[0].init.headers.authorization, `Bearer ${LLM_SCHLUESSEL_BEISPIEL}`);
      assert.equal(
        seen[0].init.headers.authorization.includes(ANTHROPIC_SENTINEL_KEY),
        false,
        "der Anthropic-Schluessel darf nie an den Fremdanbieter gehen",
      );
    },
  );
});

for (const [adresse, erwartet] of [
  ["https://a.test/v1", "https://a.test/v1/chat/completions"],
  ["https://b.test/v1/", "https://b.test/v1/chat/completions"],
  [" https://c.test/v1 ", "https://c.test/v1/chat/completions"],
]) {
  test(`Mit LLM_BASE_URL="${adresse}" geht die Anfrage an ${erwartet}`, async () => {
    const fehler = [];
    const { llmBaseUrl } = rohwerteLlm({ LLM_BASE_URL: adresse }, umgebungMit(fehler, {}));
    assert.deepEqual(fehler, []);
    const angefragt = [];
    await withConfigOverrides({ ...OPENAI_KOMPATIBEL, llmBaseUrl }, () =>
      createLlmProvider({
        chatCompletionsFetch: async (url, { headers }) => {
          angefragt.push({ url, schluessel: headers.authorization });
          return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
        },
      }).complete({ model: DEEPSEEK_MODEL, messages: [] }),
    );
    assert.deepEqual(angefragt, [{ url: erwartet, schluessel: `Bearer ${LLM_SCHLUESSEL_BEISPIEL}` }]);
  });
}

test("B5-R3: unbekannter Wert wirft benannt und nennt die gueltige Menge - auch __proto__ (kein Prototyp-Treffer)", async () => {
  for (const bogus of ["deepseek", "", "__proto__", "constructor"]) {
    await withConfig("llmProvider", bogus, () => {
      assert.throws(
        () => createLlmProvider(),
        (err) => {
          assert.match(err.message, /nicht unterstuetzt/);
          assert.match(err.message, /anthropic\|openai-kompatibel/);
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

test("B5-R4: der entfallene Wert LLM_PROVIDER=deepseek verweigert den Boot mit genanntem Wert - kein stiller Fallback", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env: { LLM_PROVIDER: "deepseek" } });
  assert.equal(code, 1);
  assert.match(output, /Boot wird verweigert/);
  assert.match(output, /LLM_PROVIDER="deepseek" ist unbekannt \(gueltig: anthropic\|openai-kompatibel\)/);
  assert.equal(/Gateway laeuft/.test(output), false, "kein Start trotz Fatal-Befund");
});

test("Ein ungültiger Preis in LLM_PRICES verhindert den Start, und die Meldung nennt Einstellung und Eintrag", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env: { LLM_PRICES: "modell-a=billig/0.30" } });
  assert.equal(code, 1, `erwartet Exit 1, Ausgabe:\n${output}`);
  assert.match(output, /LLM_PRICES.*modell-a=billig\/0\.30/);
});

test("B5-R5: Gegenprobe - mit gueltigem LLM_PROVIDER startet derselbe Dienst (sonst belegt R4 nur, dass nie etwas startet)", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { LLM_PROVIDER: "anthropic" } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
  } finally {
    await srv.stop();
  }
});

const ALTE_ERSATZANBIETER_WERTE = [
  [
    "Ersatzanbieter deepseek ohne dessen Schluessel",
    { LLM_PROVIDER_FALLBACK: "deepseek", DEEPSEEK_API_KEY: "" },
  ],
  [
    "unbekannter Ersatzanbieter und Sperrfrist 0",
    { LLM_PROVIDER_FALLBACK: "unbekannt", LLM_BILLING_LATCH_COOLDOWN_MS: "0" },
  ],
];

for (const [fall, alteWerte] of ALTE_ERSATZANBIETER_WERTE) {
  test(`#8649: der Dienst startet, auch wenn bei Render noch alte Werte stehen - ${fall}`, async () => {
    const srv = await starteHermesAufTestdatenbank({ env: { LLM_PROVIDER: "anthropic", ...alteWerte } });
    try {
      const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
      assert.equal(res.status, 200);
    } finally {
      await srv.stop();
    }
  });
}

test("B5-R6: openai-kompatibel ohne Adresse, Schluessel und Modell verweigert den Boot und nennt alle drei Einstellungen", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: { LLM_PROVIDER: "openai-kompatibel", LLM_BASE_URL: "", LLM_API_KEY: "", LLM_MODEL: "" },
  });
  assert.equal(code, 1);
  assert.match(output, /LLM_BASE_URL \(weil LLM_PROVIDER=openai-kompatibel\)/);
  assert.match(output, /LLM_API_KEY \(weil LLM_PROVIDER=openai-kompatibel\)/);
  assert.match(output, /LLM_MODEL \(weil LLM_PROVIDER=openai-kompatibel\)/);
});

test("B5-R8: ohne LLM_PROVIDER gilt anthropic, und ein leerer ANTHROPIC_API_KEY verweigert den Boot", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: { LLM_PROVIDER: undefined, ANTHROPIC_API_KEY: "" },
  });
  assert.equal(code, 1);
  assert.match(output, /fehlt\/ungueltig: ANTHROPIC_API_KEY \(weil LLM_PROVIDER=anthropic\)/);
});

test("B5-R7: der Anbieterwechsel ist eine reine Env-Operation - der Dienst startet ohne ANTHROPIC_API_KEY und hat Preise", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ANTHROPIC_API_KEY: "",
      LLM_PROVIDER: "openai-kompatibel",
      LLM_BASE_URL: "https://anbieter.test/v1",
      LLM_API_KEY: LLM_SCHLUESSEL_BEISPIEL,
      LLM_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
      LLM_MODEL: DEEPSEEK_MODEL,
      PRECALL_BRIEFING_MODEL: DEEPSEEK_MODEL,
    },
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
  } finally {
    await srv.stop();
  }
});
