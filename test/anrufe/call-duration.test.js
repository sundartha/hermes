import { test } from "node:test";
import assert from "node:assert/strict";
import { callMaxDurationMs } from "../../src/anrufe/call-duration.ts";

test("callMaxDurationMs: call-eigenes maxDurationS schlaegt den Default", () => {
  assert.equal(callMaxDurationMs({ maxDurationS: 60 }, 300), 60 * 1000);
});

test("callMaxDurationMs: falsy maxDurationS (0/null/undefined) faellt auf den Default (||-Semantik erhalten)", () => {
  assert.equal(callMaxDurationMs({ maxDurationS: 0 }, 300), 300 * 1000);
  assert.equal(callMaxDurationMs({ maxDurationS: null }, 300), 300 * 1000);
  assert.equal(callMaxDurationMs({}, 300), 300 * 1000);
});
