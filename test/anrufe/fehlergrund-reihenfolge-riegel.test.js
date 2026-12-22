import test from "node:test";
import assert from "node:assert/strict";
import { persistEndWithReason } from "../../src/telephony/call-termination.ts";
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

test("R3 Laufzeit je Naht: persistEndWithReason ruft recordFailureReason VOR endCall", () => {
  const seen = [];
  const store = { recordFailureReason: (id, reason) => seen.push(`reason:${reason}`) };
  const thunk = persistEndWithReason({
    store,
    callId: "call_y",
    reason: "not-placed:invite-403-D51",
    endCall: () => seen.push("end"),
  });
  thunk();
  assert.deepEqual(seen, ["reason:not-placed:invite-403-D51", "end"]);
});
