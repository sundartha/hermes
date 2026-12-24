import { test } from "node:test";
import assert from "node:assert/strict";
import { MANDATE_OUT_OF_SCOPE_VALUES } from "../../src/begriffe/anrufe.ts";

test("[NIE1] Mandat-Werteliste bleibt take_message, decline, accept_best", () => {
  assert.deepEqual([...MANDATE_OUT_OF_SCOPE_VALUES], ["take_message", "decline", "accept_best"]);
});
