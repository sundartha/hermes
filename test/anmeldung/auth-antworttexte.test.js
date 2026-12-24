import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import {
  webAuth,
  adminOnly,
  makeAccounts,
  makeSessions,
  makeAdminRoutes,
  makeWebAuthRoutes,
  signValue,
  SESSION_COOKIE_NAME,
} from "../../src/kundenkonto/web-auth.js";
import request from "../gemeinsam/testserver-anfrage.mjs";

const SECRET = "antworttexte-secret-0123456789";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_ERROR = 500;
const DB_WEG = "datenbank nicht erreichbar";

const ausfall = () => Promise.reject(new Error(DB_WEG));

async function start(ueberschreibungen = {}) {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: "admin1", email: "admin@x" });
  await accounts.setStatus("t_admin1", "active");
  const { id: adminSession } = await sessions.create({
    sub: "admin1",
    tenantId: "t_admin1",
    ttlSeconds: 3600,
  });
  await accounts.upsertOnFirstLogin({ sub: "ziel1", email: "ziel@x" });
  await accounts.setStatus("t_ziel1", "suspended");
  const { id: zielSession } = await sessions.create({
    sub: "ziel1",
    tenantId: "t_ziel1",
    ttlSeconds: 3600,
  });
  await accounts.upsertOnFirstLogin({ sub: "kunde1", email: "kunde@x" });
  await accounts.setStatus("t_kunde1", "active");
  const { id: kundenSession } = await sessions.create({
    sub: "kunde1",
    tenantId: "t_kunde1",
    ttlSeconds: 3600,
  });
  const konten = { ...accounts, ...ueberschreibungen.accounts };
  const sitzungen = { ...sessions, ...ueberschreibungen.sessions };
  const webAuthMw = webAuth({ secret: SECRET, sessions: sitzungen, accounts: konten });
  const app = express();
  app.use(express.json());
  app.use(
    makeAdminRoutes({
      accounts: konten,
      sessions: sitzungen,
      audit: { record: async () => {} },
      webAuthMw,
      adminMw: adminOnly({ adminEmails: ["admin@x"] }),
      store,
    }),
  );
  app.use(
    makeWebAuthRoutes({
      secret: SECRET,
      ttlSeconds: 3600,
      accounts: konten,
      sessions: sitzungen,
      devLoginEnabled: true,
    }),
  );
  app.get("/probe", webAuthMw, (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(adminSession, SECRET))}`,
    cookieGesperrt: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(zielSession, SECRET))}`,
    cookieKunde: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(kundenSession, SECRET))}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function mitServer(ueberschreibungen, pruefung) {
  const s = await start(ueberschreibungen);
  try {
    await pruefung(s);
  } finally {
    await s.close();
  }
}

test("Anmeldung: Dev-Login mit Datenbankfehler antwortet 500 mit dem Text dev-login fehlgeschlagen", async () => {
  await mitServer({ sessions: { create: ausfall } }, async (s) => {
    const res = await request("POST", `${s.base}/auth/dev-login`, { body: {} });
    assert.equal(res.status, HTTP_ERROR);
    assert.equal(res.body, "dev-login fehlgeschlagen");
  });
});

const FEHLERANTWORTEN = Object.freeze([
  {
    fall: "Anmeldung: geschuetzte Route ohne Sitzung",
    ueberschreibungen: {},
    methode: "GET",
    pfad: "/probe",
    sitzung: null,
    status: HTTP_UNAUTHORIZED,
    kennung: "unauthorized",
  },
  {
    fall: "Anmeldung: geschuetzte Route mit Sitzung eines gesperrten Tenants",
    ueberschreibungen: {},
    methode: "GET",
    pfad: "/probe",
    sitzung: "cookieGesperrt",
    status: HTTP_FORBIDDEN,
    kennung: "forbidden",
  },
  {
    fall: "Anmeldung: Fehler bei der Sitzungspruefung",
    ueberschreibungen: { sessions: { get: ausfall } },
    methode: "GET",
    pfad: "/probe",
    sitzung: "cookie",
    status: HTTP_UNAUTHORIZED,
    kennung: "unauthorized",
  },
  {
    fall: "Admin: Tenant-Liste ohne Sitzung",
    ueberschreibungen: {},
    methode: "GET",
    pfad: "/api/admin/tenants",
    sitzung: null,
    status: HTTP_UNAUTHORIZED,
    kennung: "unauthorized",
  },
  {
    fall: "Admin: Tenant-Liste mit Sitzung ohne Adminrecht",
    ueberschreibungen: {},
    methode: "GET",
    pfad: "/api/admin/tenants",
    sitzung: "cookieKunde",
    status: HTTP_FORBIDDEN,
    kennung: "forbidden",
  },
  {
    fall: "Admin: Tenant-Liste mit Datenbankfehler",
    ueberschreibungen: { accounts: { listTenants: ausfall } },
    methode: "GET",
    pfad: "/api/admin/tenants",
    sitzung: "cookie",
    status: HTTP_ERROR,
    kennung: "internal_error",
  },
  {
    fall: "Admin: approve mit Datenbankfehler",
    ueberschreibungen: { accounts: { setStatus: ausfall } },
    methode: "POST",
    pfad: "/api/admin/tenants/t_ziel1/approve",
    sitzung: "cookie",
    status: HTTP_ERROR,
    kennung: "internal_error",
  },
  {
    fall: "Admin: suspend mit Datenbankfehler",
    ueberschreibungen: { accounts: { setStatus: ausfall } },
    methode: "POST",
    pfad: "/api/admin/tenants/t_ziel1/suspend",
    sitzung: "cookie",
    status: HTTP_ERROR,
    kennung: "internal_error",
  },
]);

for (const { fall, ueberschreibungen, methode, pfad, sitzung, status, kennung } of FEHLERANTWORTEN) {
  test(`${fall} antwortet ${status} mit der Kennung ${kennung}`, async () => {
    await mitServer(ueberschreibungen, async (s) => {
      const res = await request(methode, `${s.base}${pfad}`, sitzung ? { cookie: s[sitzung] } : {});
      assert.equal(res.status, status);
      assert.deepEqual(JSON.parse(res.body), { error: kennung }, `error ist die Kennung ${kennung}`);
    });
  });
}

test("Anmeldung: geschuetzte Route mit gueltiger Sitzung antwortet 200", async () => {
  await mitServer({}, async (s) => {
    const mitSitzung = await request("GET", `${s.base}/probe`, { cookie: s.cookie });
    assert.equal(mitSitzung.status, HTTP_OK);
  });
});

async function bekanntUndUnbekannt(aktion, erwartetStatus) {
  await mitServer({}, async (s) => {
    const bekannt = await request("POST", `${s.base}/api/admin/tenants/t_ziel1/${aktion}`, {
      cookie: s.cookie,
    });
    assert.equal(bekannt.status, HTTP_OK);
    assert.deepEqual(JSON.parse(bekannt.body), { tenantId: "t_ziel1", status: erwartetStatus });
    const res = await request("POST", `${s.base}/api/admin/tenants/t_unbekannt/${aktion}`, {
      cookie: s.cookie,
    });
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(JSON.parse(res.body), { error: "tenant_not_found" }, "error ist die Kennung tenant_not_found");
  });
}

test("Admin: approve eines unbekannten Tenants antwortet 404, eines bekannten 200", async () => {
  await bekanntUndUnbekannt("approve", "active");
});

test("Admin: suspend eines unbekannten Tenants antwortet 404, eines bekannten 200", async () => {
  await bekanntUndUnbekannt("suspend", "suspended");
});
