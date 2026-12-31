import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDefaultState, createCall } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

test("createCall: ein Anruf ohne genannten Anbieter läuft über Telnyx", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = createCall(s, {
    direction: "outbound",
    from: "+15005550006",
    to: "+49150",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  assert.equal(call.provider, "telnyx");
});

test("createCall ohne tenantId -> Throw, kein Default-Bucket (P3 fail-closed)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  assert.throws(
    () => createCall(s, { direction: "outbound", from: "+491", to: "+490" }),
    /tenantId ist Pflicht/,
  );
  assert.equal(s.calls.length, 0, "kein Call ohne Tenant angelegt");
});

test("createCall mit explizitem tenantId -> Call dem Tenant zugeordnet (P3)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = createCall(s, { direction: "inbound", from: "+491", to: "+490", tenantId: "B" });
  assert.equal(call.tenantId, "B");
});
