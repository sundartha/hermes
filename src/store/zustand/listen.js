import { tenantsOf } from "./grundlagen.js";
import { findTenant } from "./mandant.ts";

export function allTenantIds(state) {
  return tenantsOf(state).map((tenant) => tenant.id);
}

export function tenantIdpSubject(state, tenantId) {
  return findTenant(state, tenantId)?.idpSubject ?? null;
}

export function tenantsForPaymentMethodTypeReconcile(state) {
  return tenantsOf(state).filter(
    (tenant) => tenant.stripePaymentMethodId && !tenant.stripePaymentMethodType,
  );
}
