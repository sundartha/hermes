import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutboundGates } from "../../src/anrufe/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";

const PROFIL_OHNE_FREIGABEN = Object.freeze({
  unrestricted: false,
  allowedCountryCodes: null,
  maxCallsPerHour: null,
  allowedNumbers: [],
});

test("Ein Kunde ohne aktives Abo kann eine Nummer, die nicht freigegeben ist, nicht anrufen: 403 mit der Kennung allowlist", async () => {
  const { gates } = makeOutboundGates({
    store: mitSperreGelesen({
      countOutboundCallsSince: () => 0,
      tenantInactive: () => false,
      billingHoldActive: () => null,
      tenantActiveSubscriber: () => false,
    }),
    config: withConfigNamespaces({ allowedCountryCodes: ["+49"], maxCallsPerHour: 100, perTargetWindowMs: 3600000, perTargetCallCap: 100 }),
    requestTenant: () => "T",
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
  });
  const { status, body, audit } = await gates.find(({ name }) => name === "number_gate").run({
    req: {},
    to: "+491711234567",
    koerper: {},
    requestedBy: "owner",
    tenantId: "T",
    kunde: { ownerName: "Alice", country: "DE", privateNumber: null, profile: PROFIL_OHNE_FREIGABEN },
    profile: PROFIL_OHNE_FREIGABEN,
    language: "de",
  });
  assert.deepEqual({ status, body, grund: audit.grund }, { status: 403, body: { error: "allowlist" }, grund: "allowlist" });
});
