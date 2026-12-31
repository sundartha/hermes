import { test } from "node:test";
import assert from "node:assert/strict";
import { unpricedModels } from "../../src/konfiguration/boot-guard.ts";
import { PRICES } from "../_prices.js";

test("T-P3-07: unpricedModels meldet exakt die IDs ohne Preistabellen-Eintrag", () => {
  assert.deepEqual(
    unpricedModels(["claude-haiku-4-5", "claude-opus-4-5-20260101"], PRICES.modelPricesUsd),
    ["claude-opus-4-5-20260101"],
  );
});
