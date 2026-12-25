import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import * as ops from "../../src/store/state-ops.js";

function neuerAnruf() {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = ops.createCall(state, { direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  return { state, callId: call.id };
}

test("Ein neuer Anruf ist aktiv und hat noch kein Kostenprofil", () => {
  const { state, callId } = neuerAnruf();
  const call = ops.getCall(state, callId);
  assert.equal(call.status, "active");
  assert.equal(call.costProfile, null);
});

test("Ein unbekanntes Kostenprofil wird abgelehnt und nicht eingetragen", () => {
  const { state, callId } = neuerAnruf();
  assert.throws(() => ops.recordCostProfile(state, callId, "quatsch"));
  assert.equal(ops.getCall(state, callId).costProfile, null);
});

test("Ein fehlendes Kostenprofil ändert den Anruf nicht", () => {
  const { state, callId } = neuerAnruf();
  const { call, changed } = ops.recordCostProfile(state, callId, null);
  assert.equal(changed, false);
  assert.equal(call.costProfile, null);
});

test("Das zuerst eingetragene Kostenprofil bleibt, ein zweites ändert es nicht", () => {
  const { state, callId } = neuerAnruf();
  const erstes = ops.recordCostProfile(state, callId, KOSTENPROFIL.TELNYX_BUDGET);
  assert.equal(erstes.changed, true);
  assert.equal(erstes.call.costProfile, KOSTENPROFIL.TELNYX_BUDGET);
  const zweites = ops.recordCostProfile(state, callId, KOSTENPROFIL.EL_CONVAI_SIP);
  assert.equal(zweites.changed, false);
  assert.equal(zweites.call.costProfile, KOSTENPROFIL.TELNYX_BUDGET);
});
