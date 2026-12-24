import test from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  registerTenant,
  tenantMayRequestNumber,
  requestNumber,
  setTenantSubscription,
  setSuspendedAtIfAbsent,
} from "../../src/store/state-ops.js";
import { TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { REQUEST_NUMBER_REASON } from "../../src/begriffe/nummern-vergabe.ts";

const CAPS = { maxNumbers: 10, maxNumbersPerTenant: 10 };

function setStatus(s, tenantId, status) {
  const tenant = s.tenants.find((t) => t.id === tenantId);
  tenant.status = status;
}

test("aktiver Tenant (Bestandspfad) -> ok, unveraendert", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_active", {});
  assert.equal(tenantMayRequestNumber(s, "t_active"), true);
});

test("suspended + Kopie aktiv -> ok (Abo bei Stripe aktiv, Aktivierung laeuft noch)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_pending", {});
  setStatus(s, "t_pending", TENANT_STATUS.SUSPENDED);
  setTenantSubscription(s, "t_pending", { zustand: "aktiv" });
  assert.equal(tenantMayRequestNumber(s, "t_pending"), true, "ein Mandant mit Kopie aktiv darf eine Nummer anfordern");
});

test("suspended + Kopie aktiv + suspendedAt gesetzt -> gesperrt (Sperre gewinnt ueber die Kopie)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_locked", {});
  setStatus(s, "t_locked", TENANT_STATUS.SUSPENDED);
  setTenantSubscription(s, "t_locked", { zustand: "aktiv" });
  setSuspendedAtIfAbsent(s, "t_locked", new Date().toISOString());
  assert.equal(tenantMayRequestNumber(s, "t_locked"), false);
});

test("closed + Kopie aktiv -> gesperrt (closed schliesst die Kopie hart aus)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_closed", {});
  setStatus(s, "t_closed", TENANT_STATUS.CLOSED);
  setTenantSubscription(s, "t_closed", { zustand: "aktiv" });
  assert.equal(tenantMayRequestNumber(s, "t_closed"), false);
});

test("suspended OHNE Kopie aktiv -> gesperrt (Bestandsverhalten unveraendert)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_plain_suspended", {});
  setStatus(s, "t_plain_suspended", TENANT_STATUS.SUSPENDED);
  assert.equal(tenantMayRequestNumber(s, "t_plain_suspended"), false);
});

test("suspended + Kopie zahlung_offen -> gesperrt", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_offen", {});
  setStatus(s, "t_offen", TENANT_STATUS.SUSPENDED);
  setTenantSubscription(s, "t_offen", { zustand: "zahlung_offen" });
  assert.equal(tenantMayRequestNumber(s, "t_offen"), false);
});

test("unbekannter Tenant -> false", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  assert.equal(tenantMayRequestNumber(s, "t_ghost"), false);
});

test("requestNumber nutzt tenantMayRequestNumber: suspended+Kopie aktiv -> ok, ohne Kopie aktiv -> tenant_inactive", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_req_pending", {});
  setStatus(s, "t_req_pending", TENANT_STATUS.SUSPENDED);
  setTenantSubscription(s, "t_req_pending", { zustand: "aktiv" });
  const ok = requestNumber(s, { tenantId: "t_req_pending", ...CAPS });
  assert.equal(ok.ok, true, "mit Kopie aktiv wird die Nummer vergeben");

  const s2 = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s2, "t_req_plain", {});
  setStatus(s2, "t_req_plain", TENANT_STATUS.SUSPENDED);
  const denied = requestNumber(s2, { tenantId: "t_req_plain", ...CAPS });
  assert.equal(denied.ok, false);
  assert.equal(denied.fehler, REQUEST_NUMBER_REASON.TENANT_INACTIVE);
});
