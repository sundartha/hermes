import { after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, adminOnly, makeAccounts, makeSessions, signValue, makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { makeBillingRoutes } from "../../src/billing/routen/api-billing.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeDefaultState } from "../gemeinsam/anrufzustand.js";
import { TENANT_STATUS, KYC_LEVEL, tenantActiveSubscriber } from "../../src/begriffe/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const SECRET = "auth-p6-web-secret-0123456789";
const ADMIN_EMAILS = ["admin@x"];

const PROBE_TENANT_ID = "t_p6_probe";
const RETRY_TENANT_ID = "t_p6_retry";
const ANLEGEN = { method: "POST", path: "/api/onboard", body: { tenantId: PROBE_TENANT_ID } };
const ERNEUT_KAUFEN = { method: "POST", path: "/api/onboard/retry", body: { tenantId: RETRY_TENANT_ID } };
const KOSTEN = { method: "GET", path: "/api/billing/platform-costs" };
const OPERATOR_ROUTES = [ANLEGEN, ERNEUT_KAUFEN, KOSTEN];

const OPERATOR_CONFIG = withConfigNamespaces({
  paymentEnabled: true,
  maxNumbersPerTenant: 5,
  provisioningEnabled: false,
  provisioningCountry: "DE",
  forceNumberCountry: "",
  geoEnabled: false,
  defaultTenantBudgetCents: 0,
  numberMonthlyCostCents: 92,
  platformFixedCostUsdCentsPerMonth: 600,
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

  const state = {
    ...makeDefaultState(),
    tenants: [{ id: RETRY_TENANT_ID, status: TENANT_STATUS.ACTIVE, kycLevel: KYC_LEVEL.CARD, country: "DE" }],
    numbers: [],
    numberAssignments: [],
    provisioningJobs: [],
  };
  await db.query("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, $2, $3, 'DE')", [RETRY_TENANT_ID, TENANT_STATUS.ACTIVE, KYC_LEVEL.CARD]);
  assert.equal(await onboardSpeicher.ensureTenant(RETRY_TENANT_ID), true);

  const store = {
    state,
    withStoreLock: (fn) => Promise.resolve().then(fn),
    tenantActiveSubscriber: (tenantId, minLevel) =>
      tenantActiveSubscriber(state.tenants.find(({ id }) => id === tenantId), minLevel),
    aktiveNummern: async () => state.numbers.filter(({ status }) => status === "active"),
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
      mandantZuAnmeldung: mandantZuAnmeldungIn(onboardSpeicher),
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
  const { rows: kunden } = await app.db.query("SELECT id FROM tenant WHERE id = $1", [PROBE_TENANT_ID]);
  assert.deepEqual(kunden, [], "die abgelehnte Anfrage hat keinen Kunden angelegt");
  const { rows: nummern } = await app.db.query("SELECT id FROM number WHERE tenant_id = $1", [PROBE_TENANT_ID]);
  assert.deepEqual(nummern, [], "die abgelehnte Anfrage hat keine Nummer angelegt");
  assert.deepEqual(app.billingDouble.log, [], "kein Billing-Double-Aufruf");
  assert.deepEqual(app.provisioningDouble.log, [], "kein Provisioning-Double-Aufruf");
}

const fuerAdmins = await setup();
after(() => fuerAdmins.close());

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

for (const { admin, sitzung } of [
  { admin: "Ein Admin aus ADMIN_EMAILS", sitzung: "adminSession" },
  { admin: "Ein Konto mit der Rolle admin, das nicht in ADMIN_EMAILS steht,", sitzung: "adminRoleSession" },
]) {
  test(`${admin} legt einen Kunden an: Die Nummer ist in Arbeit, der Nummernkauf ist abgeschaltet`, async () => {
    const res = await request(fuerAdmins, ANLEGEN, fuerAdmins[sitzung]);
    const { status, provisioning } = await res.json();
    assert.deepEqual({ http: res.status, status, provisioning }, { http: 200, status: "provisioning", provisioning: "disabled" });
  });

  test(`${admin} stoesst den Nummernkauf eines Kunden erneut an und bekommt die Nummer genannt`, async () => {
    const res = await request(fuerAdmins, ERNEUT_KAUFEN, fuerAdmins[sitzung]);
    const { numberId } = await res.json();
    assert.deepEqual({ http: res.status, numberId }, { http: 200, numberId: "num_p6_retry" });
  });

  test(`${admin} sieht die Kosten der Plattform in Euro`, async () => {
    const res = await request(fuerAdmins, KOSTEN, fuerAdmins[sitzung]);
    const { currency } = await res.json();
    assert.deepEqual({ http: res.status, currency }, { http: 200, currency: "EUR" });
  });
}
