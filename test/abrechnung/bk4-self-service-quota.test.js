import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";

const SECRET = "quota-web-secret-0123456789";
const SUB = "quota-sub";
const TENANT = "t_quota-sub";
const SECONDS_PER_DAY = 86400;
const PERIOD_END_SEC = Math.floor(Date.now() / 1000) + 7 * SECONDS_PER_DAY;

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function setup({ paymentEnabled = true, minutenJeTarif = KONTINGENT_JE_TARIF } = {}) {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  const s = store.load();
  ops.registerTenant(s, TENANT, { firstName: "Kunde", lastName: "Q" });
  const t = s.tenants.find((x) => x.id === TENANT);
  t.idpSubject = SUB;
  ops.setTenantStripe(s, TENANT, { customerId: "cus_q", paymentMethodId: "pm_q" });
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "q@kunde.de" });
  await accounts.setStatus(TENANT, "active");
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit: () => {},
      config: withConfigNamespaces({ paymentEnabled, publicUrl: "https://test.local", minutenJeTarif }),
      billing: {},
      accounts,
      provision: async () => {},
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    db,
    cookie: cookieFor(sessionId),
    close: () => new Promise((r) => server.close(r)),
  };
}

async function getState(s) {
  const res = await request("GET", `${s.base}/api/self-service/state`, { cookie: s.cookie });
  return { status: res.status, body: JSON.parse(res.body) };
}

const IN_PERIOD_ISO = new Date((PERIOD_END_SEC - SECONDS_PER_DAY) * 1000).toISOString();
let ereignisNummer = 0;

async function seedVoice(s, { tenantId = TENANT, quantity, occurredAt = IN_PERIOD_ISO }) {
  ereignisNummer += 1;
  await s.db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await s.db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING", [tenantId]);
  await s.db.query(
    "INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at) VALUES ($1, $2, NULL, $3, $4, 0, $5)",
    [`ue_quota_${ereignisNummer}`, tenantId, USAGE_EVENT_KIND.VOICE_MINUTE, quantity, occurredAt],
  );
}

test("(a) state liefert das abgeleitete quota (included/used/remaining)", async () => {
  const s = await setup();
  try {
    await s.store.setTenantSubscription(TENANT, {
      subscriptionId: "sub_q",
      planSlug: "starter",
      currentPeriodEnd: PERIOD_END_SEC,
    });
    await seedVoice(s, { quantity: 4 });
    await seedVoice(s, { quantity: 6 });
    const { status, body } = await getState(s);
    assert.equal(status, 200);
    assert.deepEqual(body.quota, {
      includedMinutes: 30,
      usedMinutes: 10,
      remainingMinutes: 20,
      exhausted: false,
    });
  } finally {
    await s.close();
  }
});

test("(b) ohne Abo -> subscription.planSlug null UND quota null (Leerzustand)", async () => {
  const s = await setup();
  try {
    const { body } = await getState(s);
    assert.equal(body.subscription.planSlug, null);
    assert.equal(body.quota, null);
  } finally {
    await s.close();
  }
});

test("(d) Cross-Tenant: fremder Voice-Verbrauch aendert das eigene quota nicht", async () => {
  const s = await setup();
  try {
    await s.store.setTenantSubscription(TENANT, {
      subscriptionId: "sub_q",
      planSlug: "starter",
      currentPeriodEnd: PERIOD_END_SEC,
    });
    await seedVoice(s, { tenantId: "t_someone-else", quantity: 50 });
    const { body } = await getState(s);
    assert.deepEqual(body.quota, {
      includedMinutes: 30,
      usedMinutes: 0,
      remainingMinutes: 30,
      exhausted: false,
    });
  } finally {
    await s.close();
  }
});

test("(e) state ehrt persistierten currentPeriodStart (Anzeige-Fenster == Gate)", async () => {
  const s = await setup();
  try {
    const START_SEC = PERIOD_END_SEC - 5 * SECONDS_PER_DAY;
    await s.store.setTenantSubscription(TENANT, {
      subscriptionId: "sub_q",
      planSlug: "starter",
      currentPeriodStart: START_SEC,
      currentPeriodEnd: PERIOD_END_SEC,
    });
    await seedVoice(s, { quantity: 8, occurredAt: new Date((PERIOD_END_SEC - 10 * SECONDS_PER_DAY) * 1000).toISOString() });
    const { body } = await getState(s);
    assert.deepEqual(body.quota, {
      includedMinutes: 30,
      usedMinutes: 0,
      remainingMinutes: 30,
      exhausted: false,
    });
  } finally {
    await s.close();
  }
});

test("(f) aktives Abo ohne aufloesbaren Anker -> exhausted true, Rest 0 (== Gate)", async () => {
  const s = await setup();
  try {
    await s.store.setTenantSubscription(TENANT, { subscriptionId: "sub_q", planSlug: "starter" });
    const { body } = await getState(s);
    assert.equal(body.quota.exhausted, true);
    assert.equal(body.quota.remainingMinutes, 0);
  } finally {
    await s.close();
  }
});

test("(g) das Kontingent im Zustand kommt aus der Einstellung: MINUTEN_STARTER 45 und 10 gebucht ergibt 45 und Rest 35", async () => {
  const s = await setup({ minutenJeTarif: { starter: 45, business: 120 } });
  try {
    await s.store.setTenantSubscription(TENANT, {
      subscriptionId: "sub_q",
      planSlug: "starter",
      currentPeriodEnd: PERIOD_END_SEC,
    });
    await seedVoice(s, { quantity: 10 });
    const { body } = await getState(s);
    assert.deepEqual(
      body.quota,
      { includedMinutes: 45, usedMinutes: 10, remainingMinutes: 35, exhausted: false },
      "includedMinutes und remainingMinutes folgen der Einstellung, nicht dem Tarifkatalog",
    );
  } finally {
    await s.close();
  }
});
