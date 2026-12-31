import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createSecondaryLlmClient } from "../../src/elevenlabs/llm/registry.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { dauerPunkte, mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";
import { makeConfigOverrides, withFetch } from "../helpers.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const ANTHROPIC = { llmProvider: "anthropic", anthropicApiKey: "test-anthropic-key" };
const FRIST_MS = 50;
const REICHLICH_MS = 60_000;
const GESPROCHEN = "Dienstag um 14 Uhr passt Frau Mustermann gut.";
const FEHLERTEXT = "abgelehnt fuer Konto Mustermann";
const ANRUF = "call_modell_gemessen";
const ANFRAGE = { model: "modell", maxTokens: 16, messages: [{ role: "user", content: GESPROCHEN }], callId: ANRUF };

const lehntAb = (status) => () => Response.json({ type: "error", error: { type: "api_error", message: FEHLERTEXT } }, { status });
const gelingt = () => Response.json({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } });
const schweigt = (_url, { signal }) =>
  new Promise((_antworte, wirf) => {
    signal.addEventListener("abort", () => wirf(signal.reason));
  });

async function gemesseneAufrufe({ anbieter, antworten, versuche = 1, fristMs = REICHLICH_MS, sperreAb = 1_000 }) {
  let angekommen = 0;
  const modell = async (url, init) => {
    const antworte = antworten[angekommen];
    angekommen += 1;
    return antworte(url, init);
  };
  const ausgang = [];
  return withConfigOverrides({ ...anbieter, llmBackoffMs: 0, llmBreakerThreshold: sperreAb, llmBreakerCooldownMs: REICHLICH_MS }, () =>
    mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
      await withFetch(modell, async () => {
        const client = createSecondaryLlmClient({ config, zweck: "zusammenfassung", requestTimeoutMs: fristMs, maxRetries: antworten.length - 1 });
        for (let nr = 0; nr < versuche; nr += 1) {
          ausgang.push(await client.complete(ANFRAGE).then(() => "gelungen", (fehler) => fehler.reason));
        }
      });
      await telemetrie.spuele();
      return { ausgang, angekommen, aufrufe: zaehlerPunkte(exporte), dauern: dauerPunkte(exporte), roh: JSON.stringify(exporte) };
    }),
  );
}

for (const { name, anbieter, fall, antworte, fristMs, ergebnis } of [
  { name: "anthropic", anbieter: ANTHROPIC, fall: "antwortet das Modell mit 500", antworte: lehntAb(500), ergebnis: "fehler" },
  { name: "anthropic", anbieter: ANTHROPIC, fall: "antwortet das Modell nicht innerhalb der Frist", antworte: schweigt, fristMs: FRIST_MS, ergebnis: "zeitueberschreitung" },
  { name: "openai-kompatibel", anbieter: OPENAI_KOMPATIBEL, fall: "drosselt das Modell mit 429", antworte: lehntAb(429), ergebnis: "429" },
  { name: "openai-kompatibel", anbieter: OPENAI_KOMPATIBEL, fall: "antwortet das Modell nicht innerhalb der Frist", antworte: schweigt, fristMs: FRIST_MS, ergebnis: "zeitueberschreitung" },
])
  test(`Anbieter ${name}: ${fall}, steht der Aufruf einmal als ${ergebnis} mit seiner Dauer in den Messwerten, ohne Gespräch, Fehlertext und Anruf`, async () => {
    const { aufrufe, dauern, roh } = await gemesseneAufrufe({ anbieter, antworten: [antworte], fristMs });

    assert.deepEqual(aufrufe, [{ anbieter: name, vorgang: "zusammenfassung", ergebnis, wert: 1 }]);
    assert.deepEqual(dauern, [{ attribute: { anbieter: name, vorgang: "zusammenfassung" }, anzahl: 1 }]);
    assert.deepEqual([GESPROCHEN, FEHLERTEXT, ANRUF].filter((text) => roh.includes(text)), [], "Texte, die im Export stehen");
  });

test("Gelingt ein Modellaufruf erst beim dritten Versuch, zählt jeder Versuch einzeln mit seinem Ergebnis", async () => {
  const { ausgang, aufrufe, dauern } = await gemesseneAufrufe({ anbieter: ANTHROPIC, antworten: [lehntAb(500), lehntAb(429), gelingt] });

  assert.deepEqual(ausgang, ["gelungen"], "Vorbedingung: der dritte Versuch gelingt");
  assert.deepEqual(Object.fromEntries(aufrufe.map(({ ergebnis, wert }) => [ergebnis, wert])), { 429: 1, fehler: 1, ok: 1 });
  assert.deepEqual(dauern.map(({ anzahl }) => anzahl), [3]);
});

test("Sperrt die Schutzschaltung das Modell nach einem Fehler, zählt nur der Aufruf davor, denn der gesperrte findet nicht statt", async () => {
  const { ausgang, angekommen, aufrufe } = await gemesseneAufrufe({ anbieter: ANTHROPIC, antworten: [lehntAb(500)], versuche: 2, sperreAb: 1 });

  assert.deepEqual({ ausgang, angekommen }, { ausgang: ["retries-exhausted", "circuit-open"], angekommen: 1 }, "Vorbedingung: der zweite Aufruf ist gesperrt");
  assert.deepEqual(aufrufe, [{ anbieter: "anthropic", vorgang: "zusammenfassung", ergebnis: "fehler", wert: 1 }]);
});
