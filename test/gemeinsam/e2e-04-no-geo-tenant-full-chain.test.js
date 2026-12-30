import { test } from "node:test";
import assert from "node:assert/strict";
import { requestNumberForPaidTenant } from "../../src/nummern/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const HIGH = 100;
const TENANT_ID = "t_e2e04";

const bestandMitWebLoginKunde = () => ({
  tenants: [
    { id: BOOTSTRAP_TENANT_ID, status: "active" },
    { id: TENANT_ID, status: "active", firstName: "Web", ownerName: "Web Login" },
  ],
  numbers: [],
  provisioningJobs: [],
});

test("Web-Login-Tenant ohne Geo bekommt eine US-DID ohne Nummernsprache (ex E2E-04, Teil 1)", () => {
  const s = bestandMitWebLoginKunde();
  const r = requestNumberForPaidTenant(s, {
    tenantId: TENANT_ID,
    tenantCountry: null,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US", "Kauf-Land ist US ueber kauflandFuer");

  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});
