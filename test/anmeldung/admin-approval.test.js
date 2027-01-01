import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { webAuth, adminOnly, makeAccounts, makeSessions, makeAdminRoutes, signValue, SESSION_COOKIE_NAME, makeAuditStore } from "../../src/kundenkonto/eingang.ts";
import request from "../gemeinsam/testserver-anfrage.mjs";

const SECRET = "admin-test-secret-0123456789";
const ADMIN_EMAILS = ["admin@x"];

async function setup() {
  const { store, db, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  const auditStore = makeAuditStore(runner);

  await accounts.upsertOnFirstLogin({ sub: "admin1", email: "admin@x" });
  await accounts.setStatus("t_admin1", "active");
  const adminSession = (
    await sessions.create({ sub: "admin1", tenantId: "t_admin1", ttlSeconds: 3600 })
  ).id;
  await accounts.upsertOnFirstLogin({ sub: "cust1", email: "cust@x" });
  await accounts.setStatus("t_cust1", "active");
  const custSession = (
    await sessions.create({ sub: "cust1", tenantId: "t_cust1", ttlSeconds: 3600 })
  ).id;

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const adminMw = adminOnly({ adminEmails: ADMIN_EMAILS });
  const app = express();
  app.use(makeAdminRoutes({ accounts, sessions, audit: auditStore, webAuthMw, adminMw, store }));
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    db,
    store,
    accounts,
    sessions,
    adminSession,
    custSession,
    close: () => new Promise((r) => server.close(r)),
  };
}

function requestMitSitzung(method, url, sessionId) {
  const cookie = sessionId
    ? `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`
    : undefined;
  return request(method, url, { cookie });
}

const post = (url, sessionId) => requestMitSitzung("POST", url, sessionId);
const get = (url, sessionId) => requestMitSitzung("GET", url, sessionId);

test("Nicht-Admin (aktiver Kunde) -> 403 bei approve", async () => {
  const s = await setup();
  try {
    const res = await post(`${s.base}/api/admin/tenants/t_cust1/approve`, s.custSession);
    assert.equal(res.status, 403);
  } finally {
    await s.close();
  }
});

test("Admin approve -> Tenant active + Audit", async () => {
  const s = await setup();
  try {
    await s.accounts.upsertOnFirstLogin({ sub: "target1", email: "t@x" });
    const res = await post(`${s.base}/api/admin/tenants/t_target1/approve`, s.adminSession);
    assert.equal(res.status, 200);
    assert.equal((await s.accounts.resolve("target1")).status, "active");
    const rows = (await s.db.query(`SELECT action FROM audit_log WHERE tenant_id='t_target1'`))
      .rows;
    assert.ok(rows.some((r) => r.action === "tenant_approve"));
  } finally {
    await s.close();
  }
});

test("Admin approve nach Stripe-Suspendierung -> Grace-Anker geloescht (G3-Fix)", async () => {
  const s = await setup();
  try {
    await s.accounts.upsertOnFirstLogin({ sub: "target1", email: "t@x" });
    await s.accounts.setStatus("t_target1", "active");
    await s.store.ensureTenant("t_target1");
    await s.store.setSuspendedAtIfAbsent("t_target1");
    assert.notEqual(await s.store.tenantSuspendedAt("t_target1"), null, "Vorbedingung: Anker gesetzt");

    const res = await post(`${s.base}/api/admin/tenants/t_target1/approve`, s.adminSession);
    assert.equal(res.status, 200);
    assert.equal((await s.accounts.resolve("target1")).status, "active");
    assert.equal(
      await s.store.tenantSuspendedAt("t_target1"),
      null,
      "Grace-Anker nach Admin-approve geloescht (kein stale Release-Kandidat)",
    );
  } finally {
    await s.close();
  }
});

test("Admin suspend -> suspended, beide Sitzungen des Kunden sind sofort ungueltig, und das Pruefprotokoll nennt es", async () => {
  const s = await setup();
  try {
    await s.accounts.upsertOnFirstLogin({ sub: "target1", email: "t@x" });
    await s.accounts.setStatus("t_target1", "active");
    const neueSitzung = async () => (await s.sessions.create({ sub: "target1", tenantId: "t_target1", ttlSeconds: 3600 })).id;
    const sitzungen = [await neueSitzung(), await neueSitzung()];

    const res = await post(`${s.base}/api/admin/tenants/t_target1/suspend`, s.adminSession);
    assert.equal(res.status, 200);
    assert.equal((await s.accounts.resolve("target1")).status, "suspended");
    const nochGueltig = [];
    for (const sitzung of sitzungen) if ((await s.sessions.get(sitzung)).invalidated_at === null) nochGueltig.push(sitzung);
    assert.deepEqual(nochGueltig, [], "keine Sitzung des gesperrten Kunden gilt weiter");
    const rows = (await s.db.query(`SELECT action FROM audit_log WHERE tenant_id='t_target1'`))
      .rows;
    assert.ok(rows.some((r) => r.action === "tenant_suspend"));
  } finally {
    await s.close();
  }
});

test("ohne Session -> 401 (fail-closed, vor adminOnly)", async () => {
  const s = await setup();
  try {
    assert.equal((await post(`${s.base}/api/admin/tenants/t_cust1/approve`)).status, 401);
  } finally {
    await s.close();
  }
});

test("Admin approve/suspend auf nicht-existenten Tenant -> 404 (kein silent-noop, kein Audit)", async () => {
  const s = await setup();
  try {
    assert.equal(
      (await post(`${s.base}/api/admin/tenants/t_ghost/approve`, s.adminSession)).status,
      404,
    );
    assert.equal(
      (await post(`${s.base}/api/admin/tenants/t_ghost/suspend`, s.adminSession)).status,
      404,
    );
    const rows = (await s.db.query(`SELECT 1 FROM audit_log WHERE tenant_id='t_ghost'`)).rows;
    assert.equal(rows.length, 0, "kein Audit-Eintrag fuer nicht-existenten Tenant");
  } finally {
    await s.close();
  }
});

test("Admin -> 200 + listet alle Tenants (id/status, keine PII)", async () => {
  const s = await setup();
  try {
    const res = await get(`${s.base}/api/admin/tenants`, s.adminSession);
    assert.equal(res.status, 200);
    const { tenants } = JSON.parse(res.body);
    const ids = tenants.map((t) => t.id);
    assert.ok(ids.includes("t_admin1") && ids.includes("t_cust1"));
    for (const t of tenants)
      assert.deepEqual(Object.keys(t).sort(), ["createdAt", "id", "status"]);
  } finally {
    await s.close();
  }
});

test("Der Betreiber sieht seine Kunden in der Reihenfolge, in der sie dazukamen", async () => {
  const s = await setup();
  try {
    await s.db.query("DELETE FROM tenant WHERE id NOT IN ('t_admin1', 't_cust1')");
    await s.db.query("UPDATE tenant SET created_at = '2026-01-01T00:00:00Z' WHERE id = 't_cust1'");
    await s.db.query("UPDATE tenant SET created_at = '2026-02-01T00:00:00Z' WHERE id = 't_admin1'");

    const res = await get(`${s.base}/api/admin/tenants`, s.adminSession);

    assert.deepEqual(JSON.parse(res.body).tenants, [
      { id: "t_cust1", status: "active", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "t_admin1", status: "active", createdAt: "2026-02-01T00:00:00.000Z" },
    ]);
  } finally {
    await s.close();
  }
});

test("Nicht-Admin -> 403 bei tenant-list", async () => {
  const s = await setup();
  try {
    assert.equal((await get(`${s.base}/api/admin/tenants`, s.custSession)).status, 403);
  } finally {
    await s.close();
  }
});

test("ohne Session -> 401 bei tenant-list (fail-closed)", async () => {
  const s = await setup();
  try {
    assert.equal((await get(`${s.base}/api/admin/tenants`)).status, 401);
  } finally {
    await s.close();
  }
});
