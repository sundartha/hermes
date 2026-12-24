import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";

test("AL-D3-10 der Bench-Apparat leckt nicht in BASE_ENV: alle vier Werte bleiben auf dem Bestands-Default", () => {
  assert.equal(BASE_ENV.EXA_API_BASE, "");
  assert.equal(BASE_ENV.EXA_API_KEY, "");
  assert.equal(BASE_ENV.CONSULT_ENABLED, "false");
  assert.equal(BASE_ENV.IN_CALL_CONSULT_ENABLED, "false");
});
