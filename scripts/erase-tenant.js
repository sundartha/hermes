#!/usr/bin/env node
import { oeffneSpeicher } from "../src/store/eingang.js";
import { anrufdaten } from "../src/anrufdaten/eingang.ts";
import { kundendaten } from "../src/kundendaten/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";

const tenantId = process.argv[2];
const confirmed = process.argv.includes("--confirm");
if (!tenantId || !confirmed) {
  console.error("Aufruf: node scripts/erase-tenant.js <tenantId> --confirm");
  console.error("IRREVERSIBEL: loescht alle call-verknuepften Daten des Tenants.");
  process.exit(1);
}

await oeffneSpeicher();
const privateNumber = await kundendaten.privateNummerLoeschen(tenantId);
const removed = await anrufdaten.anrufeDesKundenLoeschen(tenantId);
if ((await kundendaten.kunde(tenantId)).privateNumber !== null) {
  console.error(`[erase] Tenant ${tenantId}: eigene Nummer steht noch in der Datenbank, Loeschung unvollstaendig.`);
  process.exit(1);
}
console.log(
  `[erase] Tenant ${tenantId}${tenantId === BOOTSTRAP_TENANT_ID ? " (Owner)" : ""} geloescht:`,
  `calls=${removed.calls} transcriptSegments=${removed.transcriptSegments}`,
  `actionItems=${removed.actionItems} notifications=${removed.notifications}`,
  `privateNumber=${privateNumber}`,
);
