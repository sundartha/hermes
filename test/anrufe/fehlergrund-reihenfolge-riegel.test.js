import test from "node:test";
import assert from "node:assert/strict";
import { beendeAnruf } from "../../src/anrufe/eingang.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";

test("R1 Mechanismus-Pin (Positiv-Kontrolle): persistEnd laeuft vor bill", async () => {
  const order = [];
  await neueAbrechnungsverfolgung().terminateAndBillCall({
    persistEnd: () => order.push("persist"),
    hangUp: null,
    bill: () => order.push("bill"),
  });
  assert.deepEqual(order, ["persist", "bill"]);
});

test("R3: beendeAnruf vermerkt den Fehlergrund, bevor es das Ende schreibt", async () => {
  const seen = [];
  const store = {
    recordFailureReason: (id, reason) => seen.push(`reason:${reason}`),
    endCallRecord: () => {
      seen.push("end");
    },
  };
  await beendeAnruf({ id: "call_y" }, { ende: { endstatus: "failed", fehlergrund: "not-placed:invite-403-D51" } }, { store });
  assert.deepEqual(seen, ["reason:not-placed:invite-403-D51", "end"]);
});
