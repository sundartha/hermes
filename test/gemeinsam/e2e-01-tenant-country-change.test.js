import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "e2e-01-web-secret-0123456789";
const SUB = "sub-e2e01";
const TENANT_ID = "t_sub-e2e01";

async function setup() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);

  const s = store.load();
  ops.registerTenant(s, TENANT_ID, { firstName: "E2E", lastName: "Eins" });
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
      audit: () => {},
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

test("Land-Wechsel DE->US wird begruendet abgelehnt statt still verschluckt (ex E2E-01)", async () => {
  const srv = await setup();
  try {
    const res = await abrufMitFrist(`${srv.base}/api/self-service/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: srv.cookie },
      body: JSON.stringify({ country: "US" }),
    });
    const json = await res.json();

    const geo = { country: (await srv.store.kunde(TENANT_ID)).country };
    assert.ok(
      res.status >= 400 && typeof json.error === "string",
      `SOLL: Land-Wechsel muss mit einem Fehler abgelehnt werden - gemessen: HTTP ${res.status}, ` +
        `tenant.country=${geo.country}, body=${JSON.stringify(json)}`,
    );
    assert.deepEqual(geo, { country: "DE" }, "das gespeicherte Land bleibt unveraendert");
  } finally {
    await srv.close();
  }
});
