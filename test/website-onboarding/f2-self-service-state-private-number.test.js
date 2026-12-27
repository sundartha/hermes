import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "self-service-web-secret-0123456789";
const SUB_A = "sub-a";
const TENANT_A = "t_sub-a";
const SUB_B = "sub-b";
const TENANT_B = "t_sub-b";

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function seedActiveTenant(store, accounts, { sub, tenantId }) {
  await legeMandantAn(store, tenantId, { status: "active", idpSubject: sub, firstName: "Kunde", ownerName: `Kunde ${sub}` });
  await accounts.upsertOnFirstLogin({ sub, email: `${sub}@kunde.de` });
  await accounts.setStatus(tenantId, "active");
}

async function setup() {
  const { store, db } = await makePgTestStore();
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  await seedActiveTenant(store, accounts, { sub: SUB_A, tenantId: TENANT_A });
  await seedActiveTenant(store, accounts, { sub: SUB_B, tenantId: TENANT_B });
  const { id: sessionA } = await sessions.create({
    sub: SUB_A,
    tenantId: TENANT_A,
    ttlSeconds: 3600,
  });
  const { id: sessionB } = await sessions.create({
    sub: SUB_B,
    tenantId: TENANT_B,
    ttlSeconds: 3600,
  });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: SECRET, sessions, accounts });
  const audit = () => {};
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw,
      audit,
      config: withConfigNamespaces({ paymentEnabled: false }),
      billing: {},
      provision: async () => {},
    }),
  );
  const server = await new Promise((r) => {
    const sv = app.listen(0, "127.0.0.1", () => r(sv));
  });

  return {
    base: `http://127.0.0.1:${server.address().port}`,
    store,
    cookieA: cookieFor(sessionA),
    cookieB: cookieFor(sessionB),
    close: () => new Promise((r) => server.close(r)),
  };
}

const getState = (s, cookie = s.cookieB) =>
  request("GET", `${s.base}/api/self-service/state`, { cookie });

test("(a) eigene gesetzte Nummer -> maskiert (+49 170 ••• 67), volle E.164 NIE im Body (H4)", async () => {
  const s = await setup();
  try {
    await eigeneNummerVerbinden(s.store, TENANT_B, "+491701234567");
    const res = await getState(s);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.privateNumber, "+49 170 ••• 67", "Vorwahl, drei Ziffern und die letzten zwei, Rest verdeckt");
    assert.equal(res.body.includes("491701234567"), false, "volle E.164 NIE im Body");
    assert.equal(res.body.includes("17012"), false, "mittlere Ziffern NIE im Body");
    assert.equal("privateNumber" in (body.settings || {}), false, "privateNumber NIE in settings");
  } finally {
    await s.close();
  }
});

test("(b) keine Nummer hinterlegt -> privateNumber: null", async () => {
  const s = await setup();
  try {
    const res = await getState(s);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).privateNumber, null, "kein Wert -> null");
  } finally {
    await s.close();
  }
});

test("(c) NIE eine fremde Tenant-Nummer: B sieht nur B's Nummer, nie A's (H3)", async () => {
  const s = await setup();
  try {
    await eigeneNummerVerbinden(s.store, TENANT_A, "+491999000111");
    await eigeneNummerVerbinden(s.store, TENANT_B, "+491701234567");
    const res = await getState(s, s.cookieB);
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.privateNumber, "+49 170 ••• 67", "B sieht B's maskierte Nummer");
    assert.equal(res.body.includes("1999000111"), false, "A's Ziffern NIE im B-Body");
    assert.equal(res.body.includes("0111"), false, "auch A's letzte 4 Ziffern nicht");
  } finally {
    await s.close();
  }
});

test("(d) kein Session-Cookie -> 401 (fail-closed)", async () => {
  const s = await setup();
  try {
    await eigeneNummerVerbinden(s.store, TENANT_B, "+491701234567");
    const res = await request("GET", `${s.base}/api/self-service/state`);
    assert.equal(res.status, 401);
    assert.equal(res.body.includes("491701234567"), false, "keine Nummer ohne Session");
  } finally {
    await s.close();
  }
});
