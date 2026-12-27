import assert from "node:assert/strict";
import { test } from "node:test";

process.env.LLM_PRICES = "modell-a=0.10/0.30,modell-b=0.05/0.20,claude-haiku-4-5=2/8,claude-haiku-5-5=0.10/0.50";
const { kiKostenMikroUsd } = await import("../../src/billing/eingang.ts");

const GEMISCHT = { eingabeTokens: 1000, cacheSchreibTokens: 200, cacheLeseTokens: 400, ausgabeTokens: 300 };
const LANG = { eingabeTokens: 200_000, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 1000 };

for (const { regel, modell, tokens, mikroUsd } of [
  { regel: "Ein Modell nur aus LLM_PRICES zahlt für den Zwischenspeicher den vollen Eingabepreis", modell: "modell-a", tokens: GEMISCHT, mikroUsd: 250 },
  { regel: "Das zweite Modell in LLM_PRICES hat seinen eigenen Preis", modell: "modell-b", tokens: GEMISCHT, mikroUsd: 140 },
  { regel: "Steht ein Modell auch in der Preisliste, gilt LLM_PRICES", modell: "claude-haiku-4-5", tokens: GEMISCHT, mikroUsd: 5600 },
  { regel: "LLM_PRICES ersetzt auch den höheren Listenpreis für lange Anfragen", modell: "claude-haiku-5-5", tokens: LANG, mikroUsd: 20_500 },
  { regel: "Ein Modell, das LLM_PRICES nicht nennt, behält den Listenpreis", modell: "claude-sonnet-5", tokens: GEMISCHT, mikroUsd: 8370 },
]) {
  test(`${regel}: ${modell} kostet ${mikroUsd} Mikro-USD`, () => {
    assert.equal(kiKostenMikroUsd({ modell, ...tokens }), mikroUsd);
  });
}
