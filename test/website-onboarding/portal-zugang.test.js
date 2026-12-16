import { test } from "node:test";
import assert from "node:assert/strict";
import { startIdp } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { LOGIN_ALIAS_PATHS, APP_ALIAS_PATHS } from "../../src/portal-paths.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const ZEITGRENZE_MS = 120_000;

const GATE_DETEKTOR = { DASHBOARD_PASSWORD: "auth-p7-darf-nichts-mehr-bewirken" };
const EXTERN = { "X-Forwarded-For": "203.0.113.9" };

function keineBasicChallenge(res, wo) {
  assert.equal(
    res.headers.get("www-authenticate"),
    null,
    `${wo}: keine Antwort darf eine Basic-Challenge tragen - das Gate ist gefallen`,
  );
}

test("AUTH-P7-1: /api/state ohne Sitzung -> 403, nicht 401, nicht 200 (der Datenleck-Fall)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: GATE_DETEKTOR });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: EXTERN });
    assert.equal(res.status, HTTP_FORBIDDEN);
    assert.notEqual(res.status, HTTP_UNAUTHORIZED, "kein Gate mehr");
    assert.notEqual(res.status, HTTP_OK, "200 waere der Datenleck-Fall - sofortiger Rollback");
    keineBasicChallenge(res, "GET /api/state");
    assert.ok((await res.json()).error);
    await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/api\/state grund=not_local/.test(srv.stdout));
  } finally {
    await srv.stop();
  }
});

test("AUTH-P7-2: unbekannter Pfad -> 404, in beiden Raeumen, die frueher das Gate deckte", async () => {
  const srv = await starteHermesAufPglite({ env: GATE_DETEKTOR });
  try {
    for (const pfad of ["/diese-route-gibt-es-nicht-12345", "/api/gibt-es-nicht-12345"]) {
      const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: EXTERN });
      assert.equal(res.status, HTTP_NOT_FOUND, pfad);
      keineBasicChallenge(res, `GET ${pfad}`);
    }
    const geloescht = await abrufMitFrist(`${srv.localUrl}/api/settings`, {
      method: "POST",
      headers: { ...EXTERN, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(geloescht.status, HTTP_NOT_FOUND, "POST /api/settings (P4 geloescht) bleibt 404");
  } finally {
    await srv.stop();
  }
});

test("AUTH-P7-3: die sieben Umleitungen", async () => {
  const srv = await starteHermesAufPglite({ env: GATE_DETEKTOR });
  try {
    const ERWARTUNG = [
      ["/login", "/auth/login"],
      ["/signin", "/auth/login"],
      ["/sign-in", "/auth/login"],
      ["/dashboard", "/app"],
      ["/account", "/app"],
      ["/portal", "/app"],
      ["/admin", "/app"],
    ];
    assert.deepEqual(
      [...LOGIN_ALIAS_PATHS, ...APP_ALIAS_PATHS],
      ERWARTUNG.map(([von]) => von),
    );
    for (const [von, ziel] of ERWARTUNG) {
      const res = await abrufMitFrist(`${srv.localUrl}${von}`, { redirect: "manual" });
      assert.equal(res.status, HTTP_FOUND, von);
      assert.equal(res.headers.get("location"), ziel, von);
      keineBasicChallenge(res, `GET ${von}`);
    }
    const post = await abrufMitFrist(`${srv.localUrl}/login`, { method: "POST", redirect: "manual" });
    assert.equal(post.status, HTTP_NOT_FOUND, "POST /login bleibt 404 (GET-only)");
    const admin = await abrufMitFrist(`${srv.localUrl}/api/admin/tenants`, {
      redirect: "manual",
      headers: EXTERN,
    });
    assert.notEqual(admin.status, HTTP_FOUND, "/admin-Umleitung beschattet /api/admin/* nicht");
  } finally {
    await srv.stop();
  }
});

test("AUTH-P7-4: keine Antwort traegt eine Basic-Challenge - und die MCP-Bearer-Challenge ueberlebt (Gegenprobe zu B-1)", async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: { ...GATE_DETEKTOR, MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer },
  });
  try {
    const oeffentlich = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.doesNotMatch(oeffentlich.headers.get("www-authenticate") ?? "", /^Basic/i, "GET /healthz");

    const intern = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: EXTERN });
    assert.equal(intern.status, HTTP_FORBIDDEN);
    assert.doesNotMatch(intern.headers.get("www-authenticate") ?? "", /^Basic/i, "GET /api/state");

    const fehlt = await abrufMitFrist(`${srv.localUrl}/diese-route-gibt-es-nicht-12345`);
    assert.doesNotMatch(fehlt.headers.get("www-authenticate") ?? "", /^Basic/i, "GET /fehlt");

    const umleitung = await abrufMitFrist(`${srv.localUrl}/login`, { redirect: "manual" });
    assert.doesNotMatch(umleitung.headers.get("www-authenticate") ?? "", /^Basic/i, "GET /login");

    const mcp = await abrufMitFrist(`${srv.localUrl}/mcp`, { method: "POST" });
    assert.equal(mcp.status, HTTP_UNAUTHORIZED);
    assert.doesNotMatch(mcp.headers.get("www-authenticate") ?? "", /^Basic/i, "POST /mcp");
    assert.match(mcp.headers.get("www-authenticate") ?? "", /^Bearer /, "POST /mcp Bearer-Challenge");
  } finally {
    await srv.stop();
    await idp.close();
  }
});

test("AUTH-P7-5: Pre-Mortem-Gegenprobe - der In-Process-MCP-Pfad lebt (echter Loopback, kein X-Forwarded-For)", async () => {
  const srv = await starteHermesAufPglite({ env: GATE_DETEKTOR });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/state`);
    assert.equal(res.status, HTTP_OK, "das gesetzte DASHBOARD_PASSWORD bewirkt nichts");
    const state = await res.json();
    assert.ok(Array.isArray(state.calls), "internalOnly sperrt den echten Loopback nicht aus");
  } finally {
    await srv.stop();
  }
});

test("AUTH-P7-7: das Legacy-Checkout-Paar traegt internalOnly", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: GATE_DETEKTOR });
  try {
    const setup = await abrufMitFrist(`${srv.localUrl}/api/billing/setup-checkout`, {
      method: "POST",
      headers: { ...EXTERN, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(setup.status, HTTP_FORBIDDEN, "extern: POST /api/billing/setup-checkout");
    keineBasicChallenge(setup, "POST /api/billing/setup-checkout");
    await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/api\/billing\/setup-checkout grund=not_local/.test(srv.stdout));

    const ret = await abrufMitFrist(`${srv.localUrl}/api/billing/checkout-return?session_id=cs_1`, {
      headers: EXTERN,
    });
    assert.equal(ret.status, HTTP_FORBIDDEN, "extern: GET /api/billing/checkout-return");
    keineBasicChallenge(ret, "GET /api/billing/checkout-return");
    assert.doesNotMatch(srv.stdout, /session_id/, "keine session_id in der Audit-Zeile");
    assert.doesNotMatch(srv.stdout, /cs_1/, "kein cs_1 in der Audit-Zeile");

    const setupLocal = await abrufMitFrist(`${srv.localUrl}/api/billing/setup-checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.notEqual(setupLocal.status, HTTP_FORBIDDEN, "intern: POST /api/billing/setup-checkout kommt an internalOnly vorbei");
    assert.notEqual(setupLocal.status, HTTP_NOT_FOUND, "intern: POST /api/billing/setup-checkout antwortet auch ohne Zahlungsschalter");

    const retLocal = await abrufMitFrist(`${srv.localUrl}/api/billing/checkout-return`);
    assert.equal(retLocal.status, HTTP_BAD_REQUEST, "intern: GET /api/billing/checkout-return prüft die Abfrage");
    assert.deepEqual(await retLocal.json(), { error: "session_id_required" });
  } finally {
    await srv.stop();
  }
});
