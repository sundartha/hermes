import assert from "node:assert/strict";
import test from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { createCall, isInCallConsult, makeDefaultState, markAnswered } from "../../src/store/state-ops.js";

function freshCall(state) {
  return createCall(state, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
}

test("KS-EL1: der Stempel am Anrufstart (markAnswered) bleibt WAEHREND des laufenden Anrufs erhalten - der Rueckfrage-Kostenriegel sieht ihn", () => {
  const state = makeDefaultState();
  const call = freshCall(state);

  const { changed } = markAnswered(state, call.id);
  assert.equal(changed, true, "markAnswered muss beim Anrufstart stempeln");
  assert.ok(call.answeredAt, "kein Stempel am Anrufstart");

  const rueckfrageWaehrendDesAnrufs = { askedAt: new Date().toISOString() };
  assert.equal(
    isInCallConsult(call, rueckfrageWaehrendDesAnrufs),
    true,
    "eine Rueckfrage waehrend des laufenden Anrufs muss als In-Call-Consult erkannt werden - trueUpAnsweredAt darf diesen Stempel erst am Gespraechsende anfassen, nicht vorher",
  );
});
