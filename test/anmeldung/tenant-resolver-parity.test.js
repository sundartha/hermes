import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import * as viaReexport from "../../src/request-tenant.js";
import * as canonical from "../../src/routes/_tenant.js";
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

test("Re-Export exportiert exakt dieselben Symbole wie das kanonische Modul", () => {
  const reKeys = Object.keys(viaReexport).sort();
  const canonKeys = Object.keys(canonical).sort();
  assert.deepEqual(reKeys, canonKeys, "Export-Schluessel muessen identisch sein");
  for (const expected of [
    "isLocalSocket",
    "internalIdentity",
    "tenantOwnsCall",
    "makeTenantResolver",
    "createTenantResolver",
    "makeRequestTenant",
    "OWNER_ID",
    "ANON_IDENTITY",
    "TENANT_REJECT",
  ]) {
    assert.ok(canonKeys.includes(expected), `Symbol fehlt im kanonischen Modul: ${expected}`);
  }
});

test("jeder Export ist referenz-identisch (reiner Re-Export, kein zweiter Resolver)", () => {
  for (const key of Object.keys(canonical)) {
    assert.strictEqual(
      viaReexport[key],
      canonical[key],
      `Export "${key}" divergiert zwischen request-tenant.js und routes/_tenant.js`,
    );
  }
});

test("createTenantResolver ist Alias von makeTenantResolver", () => {
  assert.strictEqual(canonical.createTenantResolver, canonical.makeTenantResolver);
});

test("Konstanten tragen ihre Bestands-Werte", () => {
  assert.equal(canonical.OWNER_ID, "owner");
  assert.equal(canonical.ANON_IDENTITY, "anon");
  assert.equal(canonical.TENANT_REJECT, "reject");
});

const RESOLVER_FACTORIES = [
  ["routes/_tenant.js::makeTenantResolver", (store) => canonical.makeTenantResolver({ store })],
  ["routes/_tenant.js::createTenantResolver", (store) => canonical.createTenantResolver({ store })],
  [
    "request-tenant.js::makeRequestTenant (Re-Export)",
    (store) => viaReexport.makeRequestTenant(store),
  ],
];

for (const [label, build] of RESOLVER_FACTORIES) {
  test(`[${label}] bekannter sub -> tenantId aus mandantZuAnmeldung, unabhaengig von jeder Env`, async () => {
    const store = makeStore({ "user-1": "tenant-a" });
    const { requestTenant } = mitAufloesung(build(store));
    assert.equal(await requestTenant(makeReq({ auth: { sub: "user-1" } })), "tenant-a");
    assert.deepEqual(store.calls, ["user-1"], "genau ein Lookup");
  });

  test(`[${label}] fehlende Identitaet (localhost/stdio) -> Owner (Bootstrap-Bindung)`, async () => {
    const store = makeStore();
    const { requestTenant } = mitAufloesung(build(store));
    assert.equal(await requestTenant(makeReq()), BOOTSTRAP_TENANT_ID);
    assert.equal(store.calls.length, 0, "fehlende Identitaet darf keinen Lookup ausloesen");
  });

  test(`[${label}] vorhandene-aber-unbekannte Identitaet -> REJECT (NIE Owner)`, async () => {
    const store = makeStore();
    const { requestTenant } = mitAufloesung(build(store));
    const result = await requestTenant(makeReq({ auth: { sub: "ghost" } }));
    assert.equal(result, canonical.TENANT_REJECT);
    assert.notEqual(result, BOOTSTRAP_TENANT_ID, "fail-closed: unbekannt darf nie Owner werden");
  });

  test(`[${label}] Web-Session (req.tenant) gewinnt vor req.auth, ohne Lookup`, async () => {
    const store = makeStore({ "user-1": "tenant-a" });
    const { requestTenant } = mitAufloesung(build(store));
    const req = makeReq({ tenant: { tenantId: "tenant-web" }, auth: { sub: "user-1" } });
    assert.equal(await requestTenant(req), "tenant-web");
    assert.equal(store.calls.length, 0, "req.tenant wird direkt genutzt, kein zweiter Lookup (R7)");
  });

  test(`[${label}] Web-Session mit leerer tenantId -> REJECT (fail-closed)`, async () => {
    const store = makeStore();
    const { requestTenant } = mitAufloesung(build(store));
    assert.equal(await requestTenant(makeReq({ tenant: { tenantId: "" } })), canonical.TENANT_REJECT);
  });

  test(`[${label}] requireTenant: REJECT -> 403 + null, gueltig -> tenant`, async () => {
    const store = makeStore({ "user-1": "tenant-a" });
    const { requireTenant } = mitAufloesung(build(store));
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

  test(`[${label}] Lesefehler der Zuordnung -> 503, die Anfrage geht nicht weiter und bekommt nie einen Kunden`, async () => {
    const store = makeStore({ "user-1": "tenant-a" }, { lesefehler: new Error("Datenbank weg") });
    const resolver = build(store);
    for (const req of [
      makeReq({ auth: { sub: "user-1" } }),
      makeReq({ headers: { "x-internal-identity": "user-1" } }),
    ]) {
      const { weiter, res } = await durchlaufen(resolver.mandantAufloesen, req);
      assert.equal(weiter, false, "die Anfrage erreicht keine Route");
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.body, { error: "tenant_lookup_failed" }, "503 traegt die Kennung tenant_lookup_failed");
      assert.equal(resolver.requestTenant(req), canonical.TENANT_REJECT, "nie ein Kunde, nie der Betreiber");
    }
  });

  test(`[${label}] ohne vorherige Aufloesung -> Identitaet ergibt REJECT, kein Lookup, nie Owner (fail-closed)`, () => {
    const store = makeStore({ "user-1": "tenant-a" });
    const { requestTenant } = build(store);
    for (const req of [
      makeReq({ auth: { sub: "user-1" } }),
      makeReq({ headers: { "x-internal-identity": "user-1" } }),
    ]) {
      assert.equal(requestTenant(req), canonical.TENANT_REJECT);
    }
    assert.deepEqual(store.calls, [], "requestTenant selbst liest nichts");
  });
}

test("tenantOwnsCall vergleicht call.tenantId mit dem Request-Tenant", () => {
  assert.equal(canonical.tenantOwnsCall({ tenantId: "t1" }, "t1"), true);
  assert.equal(canonical.tenantOwnsCall({ tenantId: "t1" }, "t2"), false);
  assert.strictEqual(viaReexport.tenantOwnsCall, canonical.tenantOwnsCall);
});
