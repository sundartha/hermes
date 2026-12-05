import { test, before } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";

let inCall;

before(async () => {
  Object.assign(process.env, BASE_ENV);
  await import("../../src/config.ts");
  inCall = await import("../../src/consult/in-call.ts");
});

test("AL-D1-6: consultClientIsPolling haelt an seinen Grenzen (frisch / genau zu alt / fehlend)", () => {
  const now = Date.now();
  const grenze = inCall.CONSULT_POLL_FRESH_MS;

  assert.equal(inCall.consultClientIsPolling({ consultPolledAtMs: now }, now), true);
  assert.equal(inCall.consultClientIsPolling({ consultPolledAtMs: now - grenze }, now), true);
  assert.equal(inCall.consultClientIsPolling({ consultPolledAtMs: now - grenze - 1 }, now), false);
  assert.equal(inCall.consultClientIsPolling({}, now), false, "fehlendes Feld -> fail-closed");
});
