#!/usr/bin/env node
import * as store from "../src/store.js";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";

const tenantId = process.argv[2];
const confirmed = process.argv.includes("--confirm");
if (!tenantId || !confirmed) {
  console.error("Aufruf: node scripts/erase-tenant.js <tenantId> --confirm");
  console.error("IRREVERSIBEL: loescht alle call-verknuepften Daten des Tenants.");
  process.exit(1);
}

await store.oeffneSpeicher();
const removed = await store.eraseTenantData(tenantId);
await store.save();
await store.drainFlushes();
if ((await store.tenantPrivateNumberLesen(tenantId)) !== null) {
  console.error(`[erase] Tenant ${tenantId}: eigene Nummer steht noch in der Datenbank, Loeschung unvollstaendig.`);
  process.exit(1);
}
console.log(
  `[erase] Tenant ${tenantId}${tenantId === BOOTSTRAP_TENANT_ID ? " (Owner)" : ""} geloescht:`,
  `calls=${removed.calls} transcriptSegments=${removed.transcriptSegments}`,
  `actionItems=${removed.actionItems} notifications=${removed.notifications}`,
  `privateNumber=${removed.privateNumber}`,
);
