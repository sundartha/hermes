import assert from "node:assert/strict";
import { test } from "node:test";

import { monotonMs } from "../../src/utils/zeitquelle.ts";

const MONOTONE_MS = 4321.5;

test("zeitquelle-monotone-millisekunden: monotonMs liefert genau den Wert der monotonen Uhr performance.now", (t) => {
  t.mock.method(performance, "now", () => MONOTONE_MS);
  assert.equal(monotonMs(), MONOTONE_MS, "monotonMs gibt die Millisekunden aus performance.now weiter");
});
