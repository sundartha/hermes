import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createRateLimiter } from "../../src/utils/middleware.ts";
import http from "node:http";
import { neueTestdatenbank } from "../testdatenbank.js";
import { applySchema } from "../../src/db/migrate.js";
import { makeAccounts, adminOnly } from "../../src/kundenkonto/eingang.ts";
import { mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";

async function setup() {
  const db = await neueTestdatenbank();
  await applySchema({ query: (t, p) => db.query(t, p), exec: (s) => db.exec(s) });
  const accounts = makeAccounts({ withClient: (fn) => fn({ query: (t, p) => db.query(t, p) }) });
  return { db, accounts };
}

test("setRole befoerdert per E-Mail zu admin", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "boss@x" });
  assert.equal(await accounts.setRole("boss@x", "admin"), true);
  assert.equal((await accounts.resolve("u1")).role, "admin");
});

test("setRole ist idempotent (zweiter Lauf = ein Effekt)", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "boss@x" });
  await accounts.setRole("boss@x", "admin");
  assert.equal(await accounts.setRole("boss@x", "admin"), true);
  assert.equal((await accounts.resolve("u1")).role, "admin");
});

test("setRole auf nicht-existente E-Mail -> false (kein silent-noop)", async () => {
  const { accounts } = await setup();
  assert.equal(await accounts.setRole("ghost@x", "admin"), false);
});

test("Wird ein Konto zum Admin, bleibt das Konto eines anderen Kunden ohne Adminrechte", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "boss@x" });
  await accounts.upsertOnFirstLogin({ sub: "u2", email: "kunde@x" });

  await accounts.setRole("boss@x", "admin");

  assert.equal((await accounts.resolve("u2")).role, "member");
});

test("Meldet sich ein Admin erneut an, bleibt er Admin", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "boss@x" });
  await accounts.setRole("boss@x", "admin");

  const anmeldung = await accounts.upsertOnFirstLogin({ sub: "u1", email: "boss@x" });

  assert.equal(anmeldung.role, "admin");
});

async function probe(tenant) {
  const app = express();
  app.use(createRateLimiter(1000));
  app.get(
    "/p",
    (req, _res, next) => {
      if (tenant) req.tenant = tenant;
      next();
    },
    adminOnly({ adminEmails: [] }),
    (_req, res) => res.json({ ok: true }),
  );
  const s = await new Promise((r) => {
    const x = app.listen(0, "127.0.0.1", () => r(x));
  });
  const base = `http://127.0.0.1:${s.address().port}`;
  const status = await new Promise((res) =>
    mitAntwortfrist(
      http.get(`${base}/p`, (r) => {
        r.resume();
        res(r.statusCode);
      }),
    ),
  );
  await new Promise((r) => s.close(r));
  return status;
}

test("adminOnly: role==='admin' (ohne Allowlist) -> 200", async () => {
  assert.equal(await probe({ role: "admin", email: null, tenantId: "t1", sub: "u1" }), 200);
});
test("adminOnly: keine Identitaet (req.tenant fehlt) -> 403 (fail-closed)", async () => {
  assert.equal(await probe(null), 403);
});
