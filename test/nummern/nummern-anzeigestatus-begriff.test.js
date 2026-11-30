import assert from "node:assert/strict";
import { test } from "node:test";

import * as begriff from "../../src/begriffe/nummern.ts";

test("nummern-anzeigestatus-begriff: die Begriffsdatei nennt genau diese Anzeigewerte einer Nummer", () => {
  assert.deepEqual(begriff.NUMBER_DISPLAY_STATUS, {
    ACTIVE: "active",
    PROVISIONING: "provisioning",
    REQUESTED: "requested",
    FAILED: "failed",
    BLOCKED: "blocked",
    NONE: "none",
  });
  assert.equal(Object.isFrozen(begriff.NUMBER_DISPLAY_STATUS), true);
});
