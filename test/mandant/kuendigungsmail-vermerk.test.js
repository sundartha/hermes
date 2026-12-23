import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cancellationMailPending,
  findTenant,
  makeDefaultState,
  registerTenant,
  setCancellationMailPending,
  tenantIdpSubject,
  tenantsPendingCancellationMail,
} from "../../src/store/state-ops.js";

const TENANT = "t_vermerk";
const UNBEKANNT = "t_unbekannt";

function freshTenantState() {
  const zustand = makeDefaultState();
  registerTenant(zustand, TENANT, { firstName: "Kunde", lastName: "N" });
  return zustand;
}

test("tenantIdpSubject: liefert den Subject-Wert, sonst null (auch unbekannter Tenant)", () => {
  const zustand = freshTenantState();
  assert.equal(tenantIdpSubject(zustand, TENANT), null);
  assert.equal(tenantIdpSubject(zustand, UNBEKANNT), null);
  findTenant(zustand, TENANT).idpSubject = "sub-123";
  assert.equal(tenantIdpSubject(zustand, TENANT), "sub-123");
});

test("setCancellationMailPending: setzt nur die uebergebenen Felder, unbekannter Tenant -> null", () => {
  const zustand = freshTenantState();
  assert.equal(setCancellationMailPending(zustand, UNBEKANNT, { pending: true }), null);
  const tenant = setCancellationMailPending(zustand, TENANT, { pending: true, receivedAt: "2026-08-14T10:00:00.000Z" });
  assert.equal(tenant.cancellationMailPending, true);
  assert.equal(tenant.cancellationMailReceivedAt, "2026-08-14T10:00:00.000Z");
  setCancellationMailPending(zustand, TENANT, { pending: false });
  assert.equal(tenant.cancellationMailPending, false);
  assert.equal(tenant.cancellationMailReceivedAt, "2026-08-14T10:00:00.000Z", "receivedAt bleibt");
  setCancellationMailPending(zustand, TENANT, { receivedAt: "2026-08-15T10:00:00.000Z" });
  assert.equal(tenant.cancellationMailPending, false, "pending bleibt");
  assert.equal(tenant.cancellationMailReceivedAt, "2026-08-15T10:00:00.000Z");
  setCancellationMailPending(zustand, TENANT);
  assert.equal(tenant.cancellationMailReceivedAt, "2026-08-15T10:00:00.000Z");
});

test("cancellationMailPending: Standard false/null, sonst die gespeicherten Werte", () => {
  const zustand = freshTenantState();
  assert.deepEqual(
    cancellationMailPending(zustand, UNBEKANNT),
    { pending: false, receivedAt: null, sprache: null },
    "ohne Vermerk keine Sprache",
  );
  assert.deepEqual(cancellationMailPending(zustand, TENANT), { pending: false, receivedAt: null, sprache: null });
  setCancellationMailPending(zustand, TENANT, { pending: true, receivedAt: "2026-08-14T10:00:00.000Z" });
  assert.deepEqual(cancellationMailPending(zustand, TENANT), {
    pending: true,
    receivedAt: "2026-08-14T10:00:00.000Z",
    sprache: null,
  });
  setCancellationMailPending(zustand, TENANT, { pending: true, receivedAt: "2026-08-14T10:00:00.000Z", sprache: "de" });
  assert.deepEqual(cancellationMailPending(zustand, TENANT), {
    pending: true,
    receivedAt: "2026-08-14T10:00:00.000Z",
    sprache: "de",
  });
  setCancellationMailPending(zustand, TENANT, { pending: true, receivedAt: "2026-08-14T10:00:00.000Z", sprache: "en" });
  assert.deepEqual(cancellationMailPending(zustand, TENANT).sprache, "en");
  setCancellationMailPending(zustand, TENANT, { pending: false });
  assert.deepEqual(
    cancellationMailPending(zustand, TENANT),
    { pending: false, receivedAt: "2026-08-14T10:00:00.000Z", sprache: null },
    "mit dem erledigten Versandauftrag verfällt die Sprache",
  );
});

test("tenantsPendingCancellationMail: nur Tenants mit ausstehender Kuendigungsmail", () => {
  const zustand = freshTenantState();
  registerTenant(zustand, "t_vermerk_anderer", { firstName: "Anderer", lastName: "N" });
  assert.deepEqual(tenantsPendingCancellationMail(zustand), []);
  setCancellationMailPending(zustand, TENANT, { pending: true });
  assert.deepEqual(tenantsPendingCancellationMail(zustand).map((tenant) => tenant.id), [TENANT]);
});
