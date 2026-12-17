import assert from "node:assert/strict";
import { test } from "node:test";

import * as begriff from "../../src/begriffe/nummern.ts";

test("nummern-anzeigestatus-begriff: die Begriffsdatei nennt genau diese Anzeigewerte einer Nummer", () => {
  assert.deepEqual(begriff.NUMBER_DISPLAY_STATUS, {
    ACTIVE: "active",
    PROVISIONING: "provisioning",
    FAILED: "failed",
    BLOCKED: "blocked",
    NONE: "none",
  }, "der Anzeigewert requested entfällt");
  assert.equal(Object.isFrozen(begriff.NUMBER_DISPLAY_STATUS), true);
});
