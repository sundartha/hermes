import { test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "p8-locked-web-secret-0123456789";
const SUB = "sub-p8locked";
const TENANT_ID = "t_sub-p8locked";

async function setup({ audit = () => {} } = {}) {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  const s = store.load();
  ops.registerTenant(s, TENANT_ID, { firstName: "P8", lastName: "Locked" });
  const tenant = s.tenants.find((t) => t.id === TENANT_ID);
  tenant.status = "active";
  tenant.idpSubject = SUB;

  await accounts.upsertOnFirstLogin({ sub: SUB, email: `${SUB}@kunde.de` });
  await accounts.setStatus(TENANT_ID, "active");
  await store.setTenantGeo(TENANT_ID, { country: "DE" });
  const { id: sessionId } = await sessions.create({ sub: SUB, tenantId: TENANT_ID, ttlSeconds: 3600 });

  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw,
      webAuthPendingMw: webAuthMw,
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
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sessionId, SECRET))}`,
    store,
    close: () => new Promise((r) => server.close(r)),
  };
}

const postSettings = (base, cookie, body) =>
  abrufMitFrist(`${base}/api/self-service/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });

test("{country:US} -> 409 country_change_unsupported/contact_support, Tenant-Geo unveraendert", async () => {
  const srv = await setup();
  try {
    const res = await postSettings(srv.base, srv.cookie, { country: "US" });
    const json = await res.json();
    assert.equal(res.status, 409);
    assert.equal(json.error, "country_change_unsupported");
    assert.equal(json.remedy, "contact_support");

    const kunde = await srv.store.kunde(TENANT_ID);
    assert.equal(kunde.country, "DE", "Tenant-Geo bleibt unveraendert");
  } finally {
    await srv.close();
  }
});

test("{country:US} -> genau ein Audit-Eintrag, der das abgelehnte Feld nennt", async () => {
  const audits = [];
  const srv = await setup({ audit: (name, _req, text) => audits.push([name, text]) });
  try {
    await postSettings(srv.base, srv.cookie, { country: "US" });
    assert.deepEqual(audits, [["self_service_settings_denied", "locked=country"]]);
  } finally {
    await srv.close();
  }
});

test("{country:US, agentName:X} -> 409 UND agentName bleibt unveraendert (kein Teil-Apply)", async () => {
  const srv = await setup();
  try {
    const res = await postSettings(srv.base, srv.cookie, { country: "US", agentName: "X" });
    assert.equal(res.status, 409);

    const ctx = await srv.store.tenantContext(TENANT_ID);
    assert.notEqual(ctx.settings.agentName, "X", "agentName darf trotz Mischpatch nicht durchsickern");
  } finally {
    await srv.close();
  }
});

test("{agentName:X} ohne country -> weiterhin 200 (keine Regression)", async () => {
  const srv = await setup();
  try {
    const res = await postSettings(srv.base, srv.cookie, { agentName: "X" });
    assert.equal(res.status, 200);
    const ctx = await srv.store.tenantContext(TENANT_ID);
    assert.equal(ctx.settings.agentName, "X");
  } finally {
    await srv.close();
  }
});
