import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

export async function aufgabenAmAnruf(store, callId, tenantId = BOOTSTRAP_TENANT_ID) {
  const { actionItems } = await store.exportTenantDataGelesen(tenantId);
  return actionItems.filter((aufgabe) => aufgabe.callId === callId);
}
