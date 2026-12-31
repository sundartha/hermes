import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { SESSION_COOKIE_NAME, webAuth, adminOnly, signValue } from "../../src/kundenkonto/web-auth.js";
import { TENANT_STATUS, BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  seedState,
  seedCall,
  mcpPost,
  toolCall,
  readToolResult,
  captureConsole,
  assertGateAbsent,
  externalIp,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;

const SECRET = "auth-p5-web-secret-0123456789";
const SESSION_TTL_MS = 3600_000;
const EXTERNAL_IP = externalIp();
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

function countMatches(text, re) {
  return (text.match(new RegExp(re, "g")) || []).length;
}

function escapeForRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function mountProbe(middlewares, requestFelder = {}) {
  const app = express();
  Object.assign(app.request, requestFelder);
  app.get("/api/probe", ...middlewares, (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const ROUTEN = [
  {
    methode: "POST",
    pfad: "/api/calls",
    body: { to: "+4915112345678", objective: "Test", opening_sentence: "Es geht um Folgendes: Test." },
  },
  { methode: "POST", pfad: "/api/calls/call_p5/cancel" },
  { methode: "GET", pfad: "/api/calls/call_p5/consult" },
  { methode: "POST", pfad: "/api/calls/call_p5/consult/answer", body: { event_id: "evt_1", answers: ["x"] } },
  { methode: "GET", pfad: "/api/state" },
  { methode: "GET", pfad: "/api/calls/call_p5" },
  { methode: "GET", pfad: "/api/tenant-data/export" },
  { methode: "POST", pfad: "/api/inbox/poll", body: {} },
];

const MANDANTEN_EINSTELLUNGEN = ["true", "false"];
const starts = new Map();
const hermesMit = (multiTenant) => starts.get(multiTenant);

before(async () => {
  for (const multiTenant of MANDANTEN_EINSTELLUNGEN) {
    starts.set(
      multiTenant,
      starteHermesAufTestdatenbank({
        env: { MULTI_TENANT: multiTenant },
        seed: seedState({ calls: [seedCall({ id: "call_p5", status: "active" })] }),
      }),
    );
  }
  await Promise.all(starts.values());
});

after(() => Promise.all([...starts.values()].map((start) => start.then((srv) => srv.stop(), () => undefined))));

for (const multiTenant of MANDANTEN_EINSTELLUNGEN) {
  test(`AUTH-P5-1: mit MULTI_TENANT=${multiTenant} weisen die internen Routen den externen Aufrufer ab (403), auditieren genau einmal und loesen keinen Seiteneffekt aus`, { timeout: ZEITGRENZE_MS }, async (testContext) => {
    const srv = await hermesMit(multiTenant);
    for (const { methode, pfad, body } of ROUTEN) {
      await testContext.test(`${methode} ${pfad}`, { timeout: ZEITGRENZE_MS }, async (t) => {
        const logBeginn = srv.stdout.length;
        const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
          method: methode,
          headers: {
            "X-Forwarded-For": "203.0.113.9",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });

        assert.equal(res.status, HTTP_FORBIDDEN);
        assertGateAbsent(res);
        assert.deepEqual(await res.json(), { error: "forbidden" }, "die Absage traegt nur ihre Kennung, keine Daten");

        const auditRegex = `\\[audit\\] auth_failed ip=\\S+ path=${escapeForRegex(pfad)} grund=not_local`;
        const neuesLog = () => srv.stdout.slice(logBeginn);
        await srv.warteBis(t, () => new RegExp(auditRegex).test(neuesLog()));
        assert.equal(countMatches(neuesLog(), auditRegex), 1, `Audit-Zeile fuer ${pfad} fehlt oder kommt mehrfach vor`);

        const store = await srv.leseSpeicher();
        assert.equal(store.calls.length, 1, "kein neuer Call entstand");
        assert.equal(store.calls[0].status, "active", "der geseedete Call wurde nicht abgebrochen");
      });
    }
  });
}

for (const [wer, headers] of [
  ["ohne X-Forwarded-For", {}],
  ["der sich mit X-Forwarded-For: 127.0.0.1 als lokal ausgibt", { "X-Forwarded-For": "127.0.0.1" }],
]) {
  test(`Ein Aufrufer von einer externen Adresse, ${wer}, bekommt auf /api/state 403`, { skip: !EXTERNAL_IP && "keine externe Interface-IP", timeout: ZEITGRENZE_MS }, async (t) => {
    const srv = await hermesMit("true");
    const logBeginn = srv.stdout.length;
    const res = await abrufMitFrist(`${srv.externalUrl}/api/state`, { headers });
    assert.equal(res.status, HTTP_FORBIDDEN);
    assert.deepEqual(await res.json(), { error: "forbidden" });
    await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/api\/state grund=not_local/.test(srv.stdout.slice(logBeginn)));
  });
}

test("AUTH-P5-2: der In-Process-MCP-Pfad ueber Loopback (ohne XFF) bleibt unveraendert offen", async () => {
  const srv = await hermesMit("true");
  const logBeginn = srv.stdout.length;
  const stateRes = await abrufMitFrist(`${srv.localUrl}/api/state`);
  assert.equal(stateRes.status, HTTP_OK);
  const state = await stateRes.json();
  assert.equal(state.agent.owner, "Jonas Beispiel");
  assert.equal(state.calls.length, 1);

  const callRes = await abrufMitFrist(`${srv.localUrl}/api/calls/call_p5`);
  assert.equal(callRes.status, HTTP_OK);

  const exportRes = await abrufMitFrist(`${srv.localUrl}/api/tenant-data/export`);
  assert.equal(exportRes.status, HTTP_OK);
  const exported = await exportRes.json();
  assert.equal(exported.tenantId, BOOTSTRAP_TENANT_ID);

  const mcpRes = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("list_calls", { language: "en" }));
  const result = await readToolResult(mcpRes);
  assert.notEqual(result?.isError, true, `MCP-Tool lieferte einen Fehler: ${JSON.stringify(result)}`);

  assert.ok(!srv.stdout.slice(logBeginn).includes("grund=not_local"), "Loopback ohne XFF darf internalOnly nie ausloesen");
});

test("AUTH-P5-3 (W9): der Audit-Eintrag von internalOnly traegt NIE den Query-String", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await hermesMit("true");
  const logBeginn = srv.stdout.length;
  const neuesLog = () => srv.stdout.slice(logBeginn);
  const res = await abrufMitFrist(`${srv.localUrl}/api/state?session_id=XYZ&code=ABC`, {
    headers: { "X-Forwarded-For": "203.0.113.9" },
  });
  assert.equal(res.status, HTTP_FORBIDDEN);
  await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/api\/state grund=not_local/.test(neuesLog()));
  assert.ok(!neuesLog().includes("XYZ"), "Stripe-session_id darf nie im Log landen");
  assert.ok(!neuesLog().includes("ABC"), "OAuth-code darf nie im Log landen");
  assert.ok(!neuesLog().includes("session_id"), "auch der Query-Feldname selbst darf nicht im Log stehen");
});

test("AUTH-P5-4 (W9): webAuth ohne Sitzungs-Cookie -> 401 grund=no_session, kein Query im Log", async () => {
  const throwing = () => {
    throw new Error("darf bei fehlendem Cookie nie aufgerufen werden");
  };
  const webAuthMw = webAuth({ secret: SECRET, sessions: { get: throwing }, accounts: { resolve: throwing } });
  const srv = await mountProbe([webAuthMw]);
  try {
    let res;
    const lines = await captureConsole(async () => {
      res = await abrufMitFrist(`${srv.base}/api/probe?session_id=XYZ&code=ABC`);
    });
    assert.equal(res.status, HTTP_UNAUTHORIZED);
    const treffer = lines.filter((line) => line.includes("[audit] auth_failed"));
    assert.equal(treffer.length, 1, "genau eine Audit-Zeile");
    assert.match(treffer[0], /path=\/api\/probe grund=no_session/);
    assert.ok(!treffer[0].includes("XYZ"));
    assert.ok(!treffer[0].includes("ABC"));
  } finally {
    await srv.close();
  }
});

test("AUTH-P5-5: webAuth mit gueltiger Sitzung, aber gesperrtem Tenant (closed) -> 403 grund=not_active", async () => {
  const sessions = {
    get: async () => ({
      invalidated_at: null,
      expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      sub: "s1",
    }),
  };
  const accounts = {
    resolve: async () => ({
      tenantId: "t1",
      role: "member",
      email: "a@b.test",
      status: TENANT_STATUS.CLOSED,
    }),
  };
  const webAuthMw = webAuth({ secret: SECRET, sessions, accounts });
  const srv = await mountProbe([webAuthMw]);
  try {
    const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue("sess_p5", SECRET))}`;
    let res;
    const lines = await captureConsole(async () => {
      res = await abrufMitFrist(`${srv.base}/api/probe`, { headers: { Cookie: cookie } });
    });
    assert.equal(res.status, HTTP_FORBIDDEN);
    const treffer = lines.filter((line) => line.includes("[audit] auth_failed"));
    assert.equal(treffer.length, 1, "genau eine Audit-Zeile");
    assert.match(treffer[0], /path=\/api\/probe grund=not_active/);
  } finally {
    await srv.close();
  }
});

test("AUTH-P5-6 (W9): adminOnly ohne Admin-Rechte -> 403 grund=not_admin, kein Query im Log", async () => {
  const srv = await mountProbe([adminOnly({ adminEmails: [] })], {
    tenant: { role: "member", email: "a@b.test" },
  });
  try {
    let res;
    const lines = await captureConsole(async () => {
      res = await abrufMitFrist(`${srv.base}/api/probe?session_id=XYZ&code=ABC`);
    });
    assert.equal(res.status, HTTP_FORBIDDEN);
    const treffer = lines.filter((line) => line.includes("[audit] auth_failed"));
    assert.equal(treffer.length, 1, "genau eine Audit-Zeile");
    assert.match(treffer[0], /path=\/api\/probe grund=not_admin/);
    assert.ok(!treffer[0].includes("XYZ"));
    assert.ok(!treffer[0].includes("ABC"));
  } finally {
    await srv.close();
  }
});
