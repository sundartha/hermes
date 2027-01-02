#!/usr/bin/env node
import { nummerndaten } from "../src/nummern/eingang.ts";
import { oeffneSpeicher } from "../src/store/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";
import { PROVIDER } from "../src/begriffe/nummern-vergabe.ts";

const e164 = process.argv[2];
const provider = process.argv[3];
const tenantId = process.argv[4] || BOOTSTRAP_TENANT_ID;
const validProviders = Object.values(PROVIDER);

if (!e164 || !validProviders.includes(provider)) {
  console.error(
    `Aufruf: node scripts/bootstrap-tenant.js <e164> <${validProviders.join("|")}> [tenantId]`,
  );
  console.error("Legt den ersten Tenant an + traegt seine aktive Nummer ein.");
  process.exit(1);
}

await oeffneSpeicher();
await nummerndaten.bootstrapTenant(e164, tenantId, provider);
console.log(
  `[bootstrap-tenant] Tenant ${tenantId} + aktive Nummer (${provider}) eingetragen (idempotent).`,
);
