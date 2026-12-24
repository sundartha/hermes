import { test } from "node:test";
import assert from "node:assert/strict";
import request from "../gemeinsam/testserver-anfrage.mjs";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { SESSION_COOKIE_NAME, webAuth, webAuthAllowPending, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { makeSelfServiceRoutes } from "../../src/kundenkonto/routen/self-service-routes.js";
import * as ops from "../../src/store/state-ops.js";
import { localeFor } from "../../src/i18n/locales.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const SECRET = "p15-date-locale-secret-0123456789";
const TENANTS = Object.freeze([
  { sub: "sub-de", tenantId: "t_sub-de", language: "de", formatLocale: "de-DE" },
  { sub: "sub-en", tenantId: "t_sub-en", language: "en", formatLocale: "en-GB" },
]);

const cookieFor = (id) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SECRET))}`;

async function seedActiveTenant(store, accounts, { sub, tenantId }) {
  const s = store.load();
  ops.registerTenant(s, tenantId, { firstName: "Kunde", lastName: sub });
  const tenant = s.tenants.find((x) => x.id === tenantId);
  tenant.status = "active";
  tenant.idpSubject = sub;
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

  const cookies = {};
  for (const tenant of TENANTS) {
    await seedActiveTenant(store, accounts, tenant);
    const { id } = await sessions.create({
      sub: tenant.sub,
      tenantId: tenant.tenantId,
      ttlSeconds: 3600,
    });
    cookies[tenant.tenantId] = cookieFor(id);
  }

  const app = express();
  app.use(express.json());
  app.use(
    makeSelfServiceRoutes({
      store,
      webAuthMw: webAuth({ secret: SECRET, sessions, accounts }),
      webAuthPendingMw: webAuthAllowPending({ secret: SECRET, sessions, accounts }),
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
    cookies,
    close: () => new Promise((r) => server.close(r)),
  };
}

function getState(s, cookie, abfrage = "") {
  return request("GET", `${s.base}/api/self-service/state${abfrage}`, { cookie });
}

test("P15b/C2: /api/self-service/state ohne Sprache liefert Englisch, formatLocale = localeFor(language).dateLocale", async () => {
  const s = await setup();
  try {
    for (const tenant of TENANTS) {
      const res = await getState(s, s.cookies[tenant.tenantId]);
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.language, "en", `${tenant.tenantId}: Seite ohne Sprache ist englisch`);
      assert.equal(
        body.formatLocale,
        localeFor(body.language).dateLocale,
        `${tenant.tenantId}: formatLocale stammt aus DERSELBEN Aufloesung wie language`,
      );
      assert.equal(body.formatLocale, "en-GB", `${tenant.tenantId}: konkreter Wert`);
    }
  } finally {
    await s.close();
  }
});

test("P15b/C2: /api/self-service/state mit sprache=de liefert Deutsch, unabhaengig vom Mandanten", async () => {
  const s = await setup();
  try {
    for (const tenant of TENANTS) {
      const res = await getState(s, s.cookies[tenant.tenantId], "?sprache=de");
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.language, "de", `${tenant.tenantId}: die deutsche Seite fragt mit sprache=de und bekommt Deutsch`);
      assert.equal(body.formatLocale, "de-DE", `${tenant.tenantId}: konkreter Wert`);
    }
  } finally {
    await s.close();
  }
});
