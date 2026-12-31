import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makeWebAuthRoutes, verifyValue } from "../../src/kundenkonto/web-auth.js";
import request from "../gemeinsam/testserver-anfrage.mjs";

const SECRET = "test-session-secret-0123456789";

async function mountRouter(deps) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(makeWebAuthRoutes(deps));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function devLogin(devLoginEnabled) {
  const srv = await mountRouter({
    secret: SECRET,
    ttlSeconds: 3600,
    postLoginPath: "/app",
    devLoginEnabled,
    accounts: { upsertOnFirstLogin: async () => ({ tenantId: "t_dev", status: "suspended", role: "member" }) },
    sessions: { create: async () => ({ id: "sess-dev-1" }) },
  });
  try {
    return await request("POST", `${srv.base}/auth/dev-login`);
  } finally {
    await srv.close();
  }
}

test("Mit eingeschaltetem Dev-Login führt die Anmeldung nach /app und setzt ein signiertes Sitzungscookie nur für diese Adresse", async () => {
  const antwort = await devLogin(true);
  assert.equal(antwort.status, 302);
  assert.equal(antwort.location, "/app");
  assert.equal(antwort.cookies.length, 1);
  const [paar, ...merkmale] = antwort.cookies[0].split("; ");
  const [name, wert] = paar.split("=");
  assert.equal(name, "__Host-session");
  assert.equal(verifyValue(decodeURIComponent(wert), SECRET), "sess-dev-1", "die Sitzung steht signiert im Cookie");
  const schutz = merkmale.filter((merkmal) => !merkmal.startsWith("Max-Age="));
  assert.deepEqual(schutz.sort(), ["HttpOnly", "Path=/", "SameSite=Lax", "Secure"], "Domain fehlt, das verlangt __Host-");
});

test("Ohne eingeschalteten Dev-Login gibt es /auth/dev-login nicht: 404 ohne Cookie", async () => {
  const antwort = await devLogin(false);
  assert.equal(antwort.status, 404);
  assert.deepEqual(antwort.cookies ?? [], []);
});
