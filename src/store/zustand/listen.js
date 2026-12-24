import { findTenant } from "./mandant.ts";

export function tenantIdpSubject(state, tenantId) {
  return findTenant(state, tenantId)?.idpSubject ?? null;
}
