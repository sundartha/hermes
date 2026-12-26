import { test } from "node:test";
import assert from "node:assert/strict";
import { postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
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
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US", "Kauf-Land ist US ueber kauflandFuer");

  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});

test("Inbound-Greeting auf der resultierenden US-DID ist englisch (ex E2E-04)", async () => {
  const s = bestandMitWebLoginKunde();
  s.numbers.push({
    id: "num_owner",
    e164: "+4915199999998",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  const r = requestNumberForPaidTenant(s, {
    tenantId: TENANT_ID,
    tenantCountry: null,
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  r.wert.number.status = "active";
  r.wert.number.e164 = "+12025550188";

  const srv = await starteHermesAufPglite({ seed: s });
  try {
    const res = await postTelnyxIncoming(srv, { to: "+12025550188", callSid: "CAe2e04" });
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.doesNotMatch(
      xml,
      /Guten Tag|Hallo|kann gerade nicht/,
      `SOLL: US-DID-Tenant darf keine deutsche Begruessung bekommen (war "${xml}")`,
    );
  } finally {
    await srv.stop();
  }
});
