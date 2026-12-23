import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeRequestTenant, TENANT_REJECT } from "../../src/kundenkonto/eingang.ts";
import { anmeldungsSpeicher, durchlaufen, mitAufloesung } from "../helpers/mandant-aufloesen.js";

const makeStore = (map = {}, optionen) => anmeldungsSpeicher(map, optionen);

function makeReq(overrides = {}) {
  return {
    auth: null,
    tenant: null,
    socket: { remoteAddress: "127.0.0.1" },
    headers: {},
    ...overrides,
  };
}

test("makeRequestTenant: bekannter sub -> tenantId aus mandantZuAnmeldung, unabhaengig von jeder Env", async () => {
  const store = makeStore({ "user-1": "tenant-a" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(makeReq({ auth: { sub: "user-1" } })), "tenant-a");
  assert.deepEqual(store.calls, ["user-1"], "genau ein Lookup");
});

test("makeRequestTenant: fehlende Identitaet (localhost/stdio) -> Owner (Bootstrap-Bindung)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(makeReq()), BOOTSTRAP_TENANT_ID);
  assert.equal(store.calls.length, 0, "fehlende Identitaet darf keinen Lookup ausloesen");
});

test("makeRequestTenant: vorhandene-aber-unbekannte Identitaet -> REJECT (NIE Owner)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const result = await requestTenant(makeReq({ auth: { sub: "ghost" } }));
  assert.equal(result, TENANT_REJECT);
  assert.notEqual(result, BOOTSTRAP_TENANT_ID, "fail-closed: unbekannt darf nie Owner werden");
});

test("makeRequestTenant: Web-Session (req.tenant) gewinnt vor req.auth, ohne Lookup", async () => {
  const store = makeStore({ "user-1": "tenant-a" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = makeReq({ tenant: { tenantId: "tenant-web" }, auth: { sub: "user-1" } });
  assert.equal(await requestTenant(req), "tenant-web");
  assert.equal(store.calls.length, 0, "req.tenant wird direkt genutzt, kein zweiter Lookup (R7)");
});

test("makeRequestTenant: Web-Session mit leerer tenantId -> REJECT (fail-closed)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(makeReq({ tenant: { tenantId: "" } })), TENANT_REJECT);
});

test("makeRequestTenant: requireTenant: REJECT -> 403 + null, gueltig -> tenant", async () => {
  const store = makeStore({ "user-1": "tenant-a" });
  const { requireTenant } = mitAufloesung(makeRequestTenant(store));
  let status;
  let body;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  const rejected = await requireTenant(makeReq({ auth: { sub: "ghost" } }), res);
  assert.equal(rejected, null);
  assert.equal(status, 403);
  assert.ok(body && typeof body.error === "string", "403 traegt eine error-Nachricht");

  const ok = await requireTenant(makeReq({ auth: { sub: "user-1" } }), null);
  assert.equal(ok, "tenant-a");
});

test("makeRequestTenant: Lesefehler der Zuordnung -> 503, die Anfrage geht nicht weiter und bekommt nie einen Kunden", async () => {
  const store = makeStore({ "user-1": "tenant-a" }, { lesefehler: new Error("Datenbank weg") });
  const resolver = makeRequestTenant(store);
  for (const req of [
    makeReq({ auth: { sub: "user-1" } }),
    makeReq({ headers: { "x-internal-identity": "user-1" } }),
  ]) {
    const { weiter, res } = await durchlaufen(resolver.mandantAufloesen, req);
    assert.equal(weiter, false, "die Anfrage erreicht keine Route");
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { error: "tenant_lookup_failed" }, "503 traegt die Kennung tenant_lookup_failed");
    assert.equal(resolver.requestTenant(req), TENANT_REJECT, "nie ein Kunde, nie der Betreiber");
  }
});

test("makeRequestTenant: ohne vorherige Aufloesung -> Identitaet ergibt REJECT, kein Lookup, nie Owner (fail-closed)", () => {
  const store = makeStore({ "user-1": "tenant-a" });
  const { requestTenant } = makeRequestTenant(store);
  for (const req of [
    makeReq({ auth: { sub: "user-1" } }),
    makeReq({ headers: { "x-internal-identity": "user-1" } }),
  ]) {
    assert.equal(requestTenant(req), TENANT_REJECT);
  }
  assert.deepEqual(store.calls, [], "requestTenant selbst liest nichts");
});
