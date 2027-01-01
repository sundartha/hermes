import { after, test } from "node:test";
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
} from "../../src/kundenkonto/eingang.ts";
import { errorHandler } from "../../src/utils/middleware.ts";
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
  await accounts.upsertOnFirstLogin({ sub: "gesperrt1", email: "gesperrt@x" });
  await accounts.setStatus("t_gesperrt1", "suspended");
  const { id: gesperrteSession } = await sessions.create({
    sub: "gesperrt1",
    tenantId: "t_gesperrt1",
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
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(adminSession, SECRET))}`,
    cookieGesperrt: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(gesperrteSession, SECRET))}`,
    cookieKunde: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(kundenSession, SECRET))}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const dienst = await start();
const beiAusfall = await start({ sessions: { create: ausfall }, accounts: { listTenants: ausfall, setStatus: ausfall } });

after(() => Promise.all([dienst.close(), beiAusfall.close()]));

const FEHLERANTWORTEN = Object.freeze([
  { fall: "Anmeldung: geschuetzte Route ohne Sitzung", methode: "GET", pfad: "/probe", sitzung: null, status: HTTP_UNAUTHORIZED, kennung: "unauthorized" },
  { fall: "Anmeldung: geschuetzte Route mit Sitzung eines gesperrten Tenants", methode: "GET", pfad: "/probe", sitzung: "cookieGesperrt", status: HTTP_FORBIDDEN, kennung: "forbidden" },
  { fall: "Admin: Tenant-Liste ohne Sitzung", methode: "GET", pfad: "/api/admin/tenants", sitzung: null, status: HTTP_UNAUTHORIZED, kennung: "unauthorized" },
  { fall: "Admin: Tenant-Liste mit Sitzung ohne Adminrecht", methode: "GET", pfad: "/api/admin/tenants", sitzung: "cookieKunde", status: HTTP_FORBIDDEN, kennung: "forbidden" },
]);

for (const { fall, methode, pfad, sitzung, status, kennung } of FEHLERANTWORTEN) {
  test(`${fall} antwortet ${status} mit der Kennung ${kennung}`, async () => {
    const res = await request(methode, `${dienst.base}${pfad}`, { cookie: dienst[sitzung] });
    assert.equal(res.status, status);
    assert.deepEqual(JSON.parse(res.body), { error: kennung });
  });
}

for (const { fall, methode, pfad } of [
  { fall: "Tenant-Liste", methode: "GET", pfad: "/api/admin/tenants" },
  { fall: "approve", methode: "POST", pfad: "/api/admin/tenants/t_ziel1/approve" },
  { fall: "suspend", methode: "POST", pfad: "/api/admin/tenants/t_ziel1/suspend" },
]) {
  test(`Admin: ${fall} mit Datenbankfehler antwortet 500 mit der Kennung internal_error`, async () => {
    const res = await request(methode, `${beiAusfall.base}${pfad}`, { cookie: beiAusfall.cookie });
    assert.equal(res.status, HTTP_ERROR);
    assert.deepEqual(JSON.parse(res.body), { error: "internal_error" });
  });
}

test("Anmeldung: Dev-Login mit Datenbankfehler antwortet 500 mit dem Text dev-login fehlgeschlagen", async () => {
  const res = await request("POST", `${beiAusfall.base}/auth/dev-login`, { body: {} });
  assert.equal(res.status, HTTP_ERROR);
  assert.equal(res.body, "dev-login fehlgeschlagen");
});

for (const [aktion, neuerStatus] of [["approve", "active"], ["suspend", "suspended"]]) {
  test(`Admin: ${aktion} eines unbekannten Tenants antwortet 404, eines bekannten 200 mit dem Status ${neuerStatus}`, async () => {
    const aufrufen = (tenant) => request("POST", `${dienst.base}/api/admin/tenants/${tenant}/${aktion}`, { cookie: dienst.cookie });
    const bekannt = await aufrufen("t_ziel1");
    const unbekannt = await aufrufen("t_unbekannt");
    assert.equal(bekannt.status, HTTP_OK);
    assert.deepEqual(JSON.parse(bekannt.body), { tenantId: "t_ziel1", status: neuerStatus });
    assert.equal(unbekannt.status, HTTP_NOT_FOUND);
    assert.deepEqual(JSON.parse(unbekannt.body), { error: "tenant_not_found" });
  });
}
