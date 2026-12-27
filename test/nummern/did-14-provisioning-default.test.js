import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";

test("Ohne Einstellung kauft Hermes keine Nummern", () => {
  assert.equal(config.provisioning.provisioningEnabled, false);
});
