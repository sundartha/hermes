import test from "node:test";
import assert from "node:assert/strict";
import { tenantMayRequestNumber, requestNumber } from "../../src/store/state-ops.js";
import { TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { REQUEST_NUMBER_REASON } from "../../src/begriffe/nummern-vergabe.ts";

const CAPS = { maxNumbers: 10, maxNumbersPerTenant: 10 };

const SPERRZEIT = "2026-01-01T00:00:00.000Z";

const bildMit = (...tenants) => ({ tenants, numbers: [] });

test("aktiver Tenant (Bestandspfad) -> ok, unveraendert", () => {
  const s = bildMit({ id: "t_active", status: TENANT_STATUS.ACTIVE });
  assert.equal(tenantMayRequestNumber(s, "t_active"), true);
});

test("suspended + Kopie aktiv -> ok (Abo bei Stripe aktiv, Aktivierung laeuft noch)", () => {
  const s = bildMit({ id: "t_pending", status: TENANT_STATUS.SUSPENDED, stripeAboZustand: "aktiv" });
  assert.equal(tenantMayRequestNumber(s, "t_pending"), true, "ein Mandant mit Kopie aktiv darf eine Nummer anfordern");
});

test("suspended + Kopie aktiv + suspendedAt gesetzt -> gesperrt (Sperre gewinnt ueber die Kopie)", () => {
  const s = bildMit({ id: "t_locked", status: TENANT_STATUS.SUSPENDED, stripeAboZustand: "aktiv", suspendedAt: SPERRZEIT });
  assert.equal(tenantMayRequestNumber(s, "t_locked"), false);
});

test("closed + Kopie aktiv -> gesperrt (closed schliesst die Kopie hart aus)", () => {
  const s = bildMit({ id: "t_closed", status: TENANT_STATUS.CLOSED, stripeAboZustand: "aktiv" });
  assert.equal(tenantMayRequestNumber(s, "t_closed"), false);
});

test("suspended OHNE Kopie aktiv -> gesperrt (Bestandsverhalten unveraendert)", () => {
  const s = bildMit({ id: "t_plain_suspended", status: TENANT_STATUS.SUSPENDED });
  assert.equal(tenantMayRequestNumber(s, "t_plain_suspended"), false);
});

test("suspended + Kopie zahlung_offen -> gesperrt", () => {
  const s = bildMit({ id: "t_offen", status: TENANT_STATUS.SUSPENDED, stripeAboZustand: "zahlung_offen" });
  assert.equal(tenantMayRequestNumber(s, "t_offen"), false);
});

test("unbekannter Tenant -> false", () => {
  const s = bildMit();
  assert.equal(tenantMayRequestNumber(s, "t_ghost"), false);
});

test("requestNumber nutzt tenantMayRequestNumber: suspended+Kopie aktiv -> ok, ohne Kopie aktiv -> tenant_inactive", () => {
  const s = bildMit({ id: "t_req_pending", status: TENANT_STATUS.SUSPENDED, stripeAboZustand: "aktiv" });
  const ok = requestNumber(s, { tenantId: "t_req_pending", ...CAPS });
  assert.equal(ok.ok, true, "mit Kopie aktiv wird die Nummer vergeben");

  const s2 = bildMit({ id: "t_req_plain", status: TENANT_STATUS.SUSPENDED });
  const denied = requestNumber(s2, { tenantId: "t_req_plain", ...CAPS });
  assert.equal(denied.ok, false);
  assert.equal(denied.fehler, REQUEST_NUMBER_REASON.TENANT_INACTIVE);
});
