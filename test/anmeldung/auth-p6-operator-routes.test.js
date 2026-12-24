import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, adminOnly, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeBillingRoutes } from "../../src/routes/api-billing.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeDefaultState, registerTenant, tenantActiveSubscriber, platformTtsUsageView } from "../../src/store/state-ops.js";
import { emptyPlatformTtsUsage } from "../../src/store.js";
import { TENANT_STATUS, KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const SECRET = "auth-p6-web-secret-0123456789";
const ADMIN_EMAILS = ["admin@x"];

const PROBE_TENANT_ID = "t_p6_probe";
const RETRY_TENANT_ID = "t_p6_retry";
const OPERATOR_ROUTES = [
  { method: "POST", path: "/api/onboard", body: { tenantId: PROBE_TENANT_ID } },
  { method: "POST", path: "/api/onboard/retry", body: { tenantId: RETRY_TENANT_ID } },
  { method: "GET", path: "/api/billing/platform-costs" },
];

const OPERATOR_CONFIG = withConfigNamespaces({
  paymentEnabled: true,
  maxNumbers: 10,
  maxNumbersPerTenant: 5,
  provisioningEnabled: false,
  provisioningCountry: "DE",
  forceNumberCountry: "",
  geoEnabled: false,
  defaultTenantBudgetCents: 0,
  numberMonthlyCostCents: 92,
  platformFixedCostUsdCentsPerMonth: 600,
  ttsCharacterQuota: 39981,
  ttsCharacterQuotaWarnPercent: 0,
  ttsQuotaCycleAnchorDay: 1,
  voiceTariffDomesticPrefixes: ["+49", "+33", "+44"],
  voiceTariffDomesticCents: 0,
  providerToBucketRateMicro: 920000,
});

async function setup() {
  const { db, runner, store: onboardSpeicher } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await accounts.upsertOnFirstLogin({ sub: "admin1", email: "admin@x" });
  await accounts.setStatus("t_admin1", "active");
  const adminSession = (
    await sessions.create({ sub: "admin1", tenantId: "t_admin1", ttlSeconds: 3600 })
  ).id;

  await accounts.upsertOnFirstLogin({ sub: "adminrole1", email: "adminrole@x" });
  await accounts.setStatus("t_adminrole1", "active");
  await accounts.setRole("adminrole@x", "admin");
  const adminRoleSession = (
    await sessions.create({ sub: "adminrole1", tenantId: "t_adminrole1", ttlSeconds: 3600 })
  ).id;

  await accounts.upsertOnFirstLogin({ sub: "cust1", email: "cust@x" });
  await accounts.setStatus("t_cust1", "active");
  const custSession = (
    await sessions.create({ sub: "cust1", tenantId: "t_cust1", ttlSeconds: 3600 })
  ).id;

  const operatorAuth = {
    webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
    adminMw: adminOnly({ adminEmails: ADMIN_EMAILS }),
  };

  const state = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(state, RETRY_TENANT_ID, { country: "DE" });
  Object.assign(state.tenants.find((t) => t.id === RETRY_TENANT_ID), { status: TENANT_STATUS.ACTIVE, kycLevel: KYC_LEVEL.CARD });
  await db.query("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, $2, $3, 'DE')", [RETRY_TENANT_ID, TENANT_STATUS.ACTIVE, KYC_LEVEL.CARD]);
  assert.equal(await onboardSpeicher.ensureTenant(RETRY_TENANT_ID), true);

  const store = {
    state,
    load: () => state,
    save: () => {},
    withStoreLock: (fn) => Promise.resolve().then(fn),
    mandantZuAnmeldung: async () => null,
    tenantActiveSubscriber: (tenantId, minLevel) => tenantActiveSubscriber(state, tenantId, minLevel),
    platformTtsUsageView: (nowIso) =>
      platformTtsUsageView({ platformTtsUsage: emptyPlatformTtsUsage() }, OPERATOR_CONFIG.billing, nowIso),
    alleNummern: async ({ status } = {}) => state.numbers.filter((eintrag) => !status || eintrag.status === status),
  };

  const billingDouble = { log: [] };
  const provisioningDouble = {
    log: [],
    queueProvisioning: async (numberId, tenantId) => {
      provisioningDouble.log.push(["queueProvisioning", numberId, tenantId]);
      return { ok: true, wert: { jobId: "job_p6" } };
    },
    runProvisioningDrainExclusive: async () => {
      provisioningDouble.log.push(["drain"]);
    },
    triggerTenantProvisioning: async (tenantId) => {
      provisioningDouble.log.push(["retry", tenantId]);
      return { ok: true, wert: { numberId: "num_p6_retry", reason: "dry_run", jobId: "job_p6_retry" } };
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    makeBillingRoutes({
      config: OPERATOR_CONFIG,
      store,
      audit: () => {},
      billing: billingDouble,
      tenant: {},
      operatorAuth,
    }),
  );
  app.use(
    makeOnboardRoutes({
      store: onboardSpeicher,
      config: OPERATOR_CONFIG,
      audit: () => {},
      provisioning: provisioningDouble,
      operatorAuth,
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    db,
    state,
    billingDouble,
    provisioningDouble,
    adminSession,
    adminRoleSession,
    custSession,
    close: () => new Promise((r) => server.close(r)),
  };
}

function request(app, route, sessionId) {
  const headers = { "Content-Type": "application/json" };
  if (sessionId) headers.Cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`;
  return abrufMitFrist(`${app.base}${route.path}`, {
    method: route.method,
    headers,
    ...(route.method === "GET" ? {} : { body: JSON.stringify(route.body || {}) }),
  });
}

async function assertNoSideEffects(app) {
  assert.ok(
    !app.state.tenants.some((t) => t.id === PROBE_TENANT_ID),
    "state.tenants enthaelt kein " + PROBE_TENANT_ID,
  );
  assert.deepEqual(app.billingDouble.log, [], "kein Billing-Double-Aufruf");
  assert.deepEqual(app.provisioningDouble.log, [], "kein Provisioning-Double-Aufruf");
}

test("AUTH-P6-1: ohne Sitzung -> 401 auf allen drei Routen, kein Basic-Challenge, keine Seiteneffekte", async () => {
  const app = await setup();
  try {
    for (const route of OPERATOR_ROUTES) {
      const res = await request(app, route, null);
      assert.equal(res.status, 401, `${route.method} ${route.path}`);
      assert.deepEqual(await res.json(), { error: "unauthorized" }, `${route.method} ${route.path}: error ist die Kennung unauthorized`);
      assert.equal(
        res.headers.get("www-authenticate"),
        null,
        `${route.method} ${route.path}: das ist webAuthGateMiddleware, nicht das Basic-Auth-Gate`,
      );
    }
    await assertNoSideEffects(app);
  } finally {
    await app.close();
  }
});

test("AUTH-P6-2: aktive Nicht-Admin-Sitzung -> 403 auf allen drei Routen, keine Seiteneffekte", async () => {
  const app = await setup();
  try {
    for (const route of OPERATOR_ROUTES) {
      const res = await request(app, route, app.custSession);
      assert.equal(res.status, 403, `${route.method} ${route.path}`);
      assert.deepEqual(await res.json(), { error: "forbidden" }, `${route.method} ${route.path}: error ist die Kennung forbidden`);
    }
    await assertNoSideEffects(app);
  } finally {
    await app.close();
  }
});

async function assertOperatorSuccess(app, sessionId) {
  for (const route of OPERATOR_ROUTES) {
    const res = await request(app, route, sessionId);
    assert.notEqual(res.status, 401, `${route.method} ${route.path}`);
    assert.notEqual(res.status, 403, `${route.method} ${route.path}`);
    assert.notEqual(res.status, 404, `${route.method} ${route.path}`);
    const json = await res.json();
    if (route.path === "/api/onboard") {
      assert.equal(res.status, 200);
      assert.equal(json.status, "provisioning");
      assert.equal(json.provisioning, "disabled");
    } else if (route.path === "/api/onboard/retry") {
      assert.equal(res.status, 200);
      assert.equal(json.numberId, "num_p6_retry");
    } else if (route.path === "/api/billing/platform-costs") {
      assert.equal(res.status, 200);
      assert.equal(json.currency, "EUR");
    }
  }
}

test("AUTH-P6-3: Admin per ADMIN_EMAILS-Allowlist -> Erfolg auf allen drei Routen", async () => {
  const app = await setup();
  try {
    await assertOperatorSuccess(app, app.adminSession);
  } finally {
    await app.close();
  }
});

test("AUTH-P6-4: Admin per role='admin' (E-Mail NICHT in der Allowlist) -> Erfolg auf allen drei Routen", async () => {
  const app = await setup();
  try {
    await assertOperatorSuccess(app, app.adminRoleSession);
  } finally {
    await app.close();
  }
});
