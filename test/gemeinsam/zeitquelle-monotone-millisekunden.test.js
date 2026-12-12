import assert from "node:assert/strict";
import { test } from "node:test";

import * as zeitquelle from "../../src/utils/zeitquelle.ts";

const MONOTONE_MS = 4321.5;

test("zeitquelle-monotone-millisekunden: monotonMs liefert genau den Wert der monotonen Uhr performance.now", (t) => {
  assert.equal(typeof zeitquelle.monotonMs, "function", "die Zeitquelle bietet die monotone Uhr in Millisekunden als monotonMs an");
  t.mock.method(performance, "now", () => MONOTONE_MS);
  assert.equal(zeitquelle.monotonMs(), MONOTONE_MS, "monotonMs gibt die Millisekunden aus performance.now weiter");
});
