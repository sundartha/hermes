import { test } from "node:test";
import assert from "node:assert/strict";
import { unpricedModels } from "../../src/konfiguration/boot-guard.ts";
import { config } from "../../src/config.ts";
import { PRICES } from "../_prices.js";

test("T-P3-07: unpricedModels meldet exakt die IDs ohne Preistabellen-Eintrag", () => {
  assert.deepEqual(
    unpricedModels(["claude-haiku-4-5", "claude-opus-4-5-20260101"], PRICES.modelPricesUsd),
    ["claude-opus-4-5-20260101"],
  );
});

test("T-P3-08: unpricedModels auf leerer Modell-Liste -> []", () => {
  assert.deepEqual(unpricedModels([], PRICES.modelPricesUsd), []);
});

test("T-P3-09: unpricedModels wirft NICHT auf der echten config-Oberflaeche (Proxy-Trap-Kontrast)", () => {
  const [known] = Object.keys(config.llm.modelPricesUsd);
  assert.ok(known, "Preistabelle darf nicht leer sein");
  assert.doesNotThrow(() => unpricedModels([known, "gibt-es-nicht"], config.llm.modelPricesUsd));
  assert.deepEqual(unpricedModels([known, "gibt-es-nicht"], config.llm.modelPricesUsd), ["gibt-es-nicht"]);
  assert.throws(() => config.llm.modelPricesUsd["gibt-es-nicht"], TypeError);
});
