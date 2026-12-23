import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  isLocalSocket,
  isTrustedLocalCaller,
  internalIdentity,
  internalTenant,
  makeRequestTenant,
  TENANT_REJECT,
} from "../../src/request-tenant.js";
import { anmeldungsSpeicher, mitAufloesung } from "../helpers/mandant-aufloesen.js";

const makeStore = (map = {}) => anmeldungsSpeicher(map);

function reqWith({ remoteAddress = "203.0.113.7", headers = {}, auth, tenant } = {}) {
  const req = { socket: { remoteAddress }, headers };
  if (auth !== undefined) req.auth = auth;
  if (tenant !== undefined) req.tenant = tenant;
  return req;
}

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

const LOCAL_ADDRS = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

test("isLocalSocket: lokale Socket-Adressen -> true", () => {
  for (const addr of LOCAL_ADDRS) {
    assert.equal(isLocalSocket(reqWith({ remoteAddress: addr })), true, addr);
  }
});

test("isLocalSocket: externe Adresse -> false", () => {
  assert.equal(isLocalSocket(reqWith({ remoteAddress: "203.0.113.7" })), false);
  assert.equal(isLocalSocket(reqWith({ remoteAddress: "10.0.0.5" })), false);
});

test("internalIdentity: localhost + Header-String -> Identitaet", () => {
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": "alice@team.test" },
  });
  assert.equal(internalIdentity(req), "alice@team.test");
});

test("internalIdentity: localhost ohne Header -> null", () => {
  const req = reqWith({ remoteAddress: "::1", headers: {} });
  assert.equal(internalIdentity(req), null);
});

test("internalIdentity: localhost + leerer Header -> null (leerer String ist falsy)", () => {
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-identity": "" } });
  assert.equal(internalIdentity(req), null);
});

test("internalIdentity: localhost + nicht-String-Header -> null (typeof-Guard)", () => {
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": ["a", "b"] },
  });
  assert.equal(internalIdentity(req), null);
});

test("internalIdentity: extern + Header gesetzt -> null (von extern faelschbar, ignoriert)", () => {
  const req = reqWith({
    remoteAddress: "203.0.113.7",
    headers: { "x-internal-identity": "evil@attacker.test" },
  });
  assert.equal(internalIdentity(req), null);
});

test("internalIdentity: Loopback-Socket + X-Forwarded-For -> null (Render-Proxy, kein Spoofing)", () => {
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": "victim@team.test", "x-forwarded-for": "203.0.113.9" },
  });
  assert.equal(internalIdentity(req), null);
});

test("internalTenant: localhost + Header-String -> Tenant", () => {
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-tenant": "B" } });
  assert.equal(internalTenant(req), "B");
});

test("internalTenant: localhost ohne Header -> null", () => {
  assert.equal(internalTenant(reqWith({ remoteAddress: "::1", headers: {} })), null);
});

test("internalTenant: localhost + leerer Header -> null (leerer String ist falsy)", () => {
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-tenant": "" } });
  assert.equal(internalTenant(req), null);
});

test("internalTenant: localhost + nicht-String-Header -> null (typeof-Guard)", () => {
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-tenant": ["B", "C"] } });
  assert.equal(internalTenant(req), null);
});

test("internalTenant: extern + Header gesetzt -> null (von extern faelschbar, ignoriert)", () => {
  const req = reqWith({ remoteAddress: "203.0.113.7", headers: { "x-internal-tenant": "B" } });
  assert.equal(internalTenant(req), null);
});

test("internalTenant: Loopback-Socket + X-Forwarded-For -> null (Render-Proxy, kein Spoofing)", () => {
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-tenant": "B", "x-forwarded-for": "203.0.113.9" },
  });
  assert.equal(internalTenant(req), null);
});

const TRUSTED_HEADER_READERS = [
  ["internalIdentity", internalIdentity, "x-internal-identity"],
  ["internalTenant", internalTenant, "x-internal-tenant"],
];

for (const [label, read, header] of TRUSTED_HEADER_READERS) {
  test(`${label}: localhost + Header -> Wert, identische Trust-Gate-Semantik`, () => {
    const local = (h) => reqWith({ remoteAddress: "127.0.0.1", headers: h });
    assert.equal(read(local({ [header]: "B" })), "B");
    assert.equal(read(local({ [header]: "B", "x-forwarded-for": "1.2.3.4" })), null);
    assert.equal(read(reqWith({ remoteAddress: "203.0.113.7", headers: { [header]: "B" } })), null);
    assert.equal(read(local({ [header]: "" })), null);
    assert.equal(read(local({ [header]: ["B", "C"] })), null);
  });
}

test("isTrustedLocalCaller: Loopback ohne X-Forwarded-For -> true (In-Process-Aufruf)", () => {
  for (const addr of LOCAL_ADDRS) {
    assert.equal(isTrustedLocalCaller(reqWith({ remoteAddress: addr, headers: {} })), true, addr);
  }
});

test("isTrustedLocalCaller: Loopback MIT X-Forwarded-For -> false (Render-Proxy von extern)", () => {
  for (const addr of LOCAL_ADDRS) {
    const req = reqWith({ remoteAddress: addr, headers: { "x-forwarded-for": "203.0.113.9" } });
    assert.equal(isTrustedLocalCaller(req), false, addr);
  }
});

test("isTrustedLocalCaller: externe Socket-Adresse -> false (mit und ohne XFF)", () => {
  assert.equal(isTrustedLocalCaller(reqWith({ remoteAddress: "203.0.113.7", headers: {} })), false);
  assert.equal(
    isTrustedLocalCaller(
      reqWith({ remoteAddress: "203.0.113.7", headers: { "x-forwarded-for": "203.0.113.7" } }),
    ),
    false,
  );
});

test("requestTenant: gesetzte Identitaet gewinnt - Web-Session und sub loesen auf (kein Kurzschluss mehr)", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const local = { remoteAddress: "127.0.0.1", headers: {} };
  assert.equal(await requestTenant(reqWith({ ...local, tenant: { tenantId: "B" } })), "B");
  assert.equal(await requestTenant(reqWith({ ...local, auth: { sub: "sub-b" } })), "B");
  assert.deepEqual(store.calls, ["sub-b"], "der Web-Session-Pfad loest ohne Lookup auf (R7)");
});

test("requestTenant: bekannter sub -> abgeleiteter Tenant", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(reqWith({ auth: { sub: "sub-b" } })), "B");
  assert.deepEqual(store.calls, ["sub-b"], "mandantZuAnmeldung wird mit dem sub-Claim aufgeloest");
});

test("requestTenant: sub vorhanden, mandantZuAnmeldung=null -> TENANT_REJECT (NIE Owner)", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const out = await requestTenant(reqWith({ auth: { sub: "sub-unbekannt" } }));
  assert.equal(out, TENANT_REJECT);
  assert.notEqual(out, BOOTSTRAP_TENANT_ID);
});

test("requestTenant: verifiziertes Token OHNE sub -> TENANT_REJECT (NIE Owner)", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const out = await requestTenant(reqWith({ auth: { email: "evil@attacker.test" } }));
  assert.equal(out, TENANT_REJECT);
  assert.notEqual(out, BOOTSTRAP_TENANT_ID, "subloses Token darf NIE auf Owner fallen");
});

test("requestTenant: subloses Token, externer Loopback+XFF -> TENANT_REJECT", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": "203.0.113.9", "x-internal-identity": "evil@x.test" },
    auth: { email: "evil@attacker.test" },
  });
  const out = await requestTenant(req);
  assert.equal(out, TENANT_REJECT);
  assert.notEqual(out, BOOTSTRAP_TENANT_ID);
});

test("requestTenant: kein auth/tenant/internal -> Bootstrap-Bindung (localhost/stdio)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: {} });
  assert.equal(await requestTenant(req), BOOTSTRAP_TENANT_ID);
  assert.deepEqual(store.calls, []);
});

test("requestTenant: localhost internalIdentity, bekannt -> Tenant", async () => {
  const store = makeStore({ "alice@team.test": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": "alice@team.test" },
  });
  assert.equal(await requestTenant(req), "B");
  assert.deepEqual(
    store.calls,
    ["alice@team.test"],
    "mandantZuAnmeldung wird mit der internal-Identitaet aufgeloest",
  );
});

test("requestTenant: localhost internalIdentity, unbekannt -> TENANT_REJECT", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": "fremd@x.test" },
  });
  assert.equal(await requestTenant(req), TENANT_REJECT);
});

test("requestTenant: req.auth hat Vorrang vor localhost-internalIdentity-Header", async () => {
  const store = makeStore({ "sub-b": "B", "evil@attacker.test": "X" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-identity": "evil@attacker.test" },
    auth: { sub: "sub-b" },
  });
  assert.equal(await requestTenant(req), "B");
  assert.deepEqual(store.calls, ["sub-b"], "nur der sub-Claim wird aufgeloest, nicht der Header");
});

test("requestTenant: localhost x-internal-tenant -> direkter Tenant, KEIN mandantZuAnmeldung", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-tenant": "B" } });
  assert.equal(await requestTenant(req), "B");
  assert.deepEqual(store.calls, [], "der durchgereichte Tenant kurzschliesst (kein zweiter Lookup)");
});

test("requestTenant: x-internal-tenant=reject -> TENANT_REJECT (fail-closed, NIE Owner)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({
    remoteAddress: "127.0.0.1",
    headers: { "x-internal-tenant": TENANT_REJECT },
  });
  const out = await requestTenant(req);
  assert.equal(out, TENANT_REJECT);
  assert.notEqual(out, BOOTSTRAP_TENANT_ID);
});

test("requestTenant: extern + x-internal-tenant -> ignoriert, kein Lookup, TENANT_REJECT", async () => {
  const store = makeStore({ B: "B" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({ remoteAddress: "203.0.113.7", headers: { "x-internal-tenant": "B" } });
  const out = await requestTenant(req);
  assert.equal(out, TENANT_REJECT);
  assert.notEqual(out, BOOTSTRAP_TENANT_ID);
  assert.deepEqual(store.calls, [], "externer X-Internal-Tenant wird ignoriert (kein Lookup)");
});

test("requestTenant: Web-Session (req.tenant) gueltig -> direkter Tenant, kein zweiter Lookup", async () => {
  const store = makeStore({ "sub-c": "C" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(reqWith({ tenant: { tenantId: "B" } })), "B");
  assert.deepEqual(
    store.calls,
    [],
    "req.tenant.tenantId wird direkt zurueckgegeben (R7: kein mandantZuAnmeldung)",
  );
});

test("requestTenant: Web-Session mit leerer tenantId -> TENANT_REJECT (fail-closed, ||)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(reqWith({ tenant: { tenantId: "" } })), TENANT_REJECT);
});

test("requestTenant: Web-Session ohne tenantId-Feld -> TENANT_REJECT (fail-closed)", async () => {
  const store = makeStore();
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  assert.equal(await requestTenant(reqWith({ tenant: {} })), TENANT_REJECT);
});

test("requestTenant: req.tenant hat Vorrang vor req.auth (staerkere Session-Identitaet)", async () => {
  const store = makeStore({ "sub-c": "C" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  const req = reqWith({ tenant: { tenantId: "B" }, auth: { sub: "sub-c" } });
  assert.equal(await requestTenant(req), "B", "req.tenant gewinnt gegen req.auth");
  assert.deepEqual(store.calls, [], "der req.auth-Pfad wird gar nicht erst betreten");
});

test("requireTenant: TENANT_REJECT -> 403 + Rueckgabe null", async () => {
  const store = makeStore();
  const { requireTenant } = mitAufloesung(makeRequestTenant(store));
  const res = fakeRes();
  const out = await requireTenant(reqWith({ tenant: { tenantId: "" } }), res);
  assert.equal(out, null);
  assert.equal(res.statusCode, 403);
  assert.ok(res.body && typeof res.body.error === "string", "403-Body traegt eine Fehlermeldung");
});

test("requireTenant: gueltiger Tenant -> Tenant-String, kein 403", async () => {
  const store = makeStore({ "sub-b": "B" });
  const { requireTenant } = mitAufloesung(makeRequestTenant(store));
  const res = fakeRes();
  const out = await requireTenant(reqWith({ auth: { sub: "sub-b" } }), res);
  assert.equal(out, "B");
  assert.equal(res.statusCode, null, "kein Status-Write auf dem Erfolgs-Pfad");
});

test("requireTenant: Web-Session-Tenant -> dessen tenantId, kein 403", async () => {
  const store = makeStore();
  const { requireTenant } = mitAufloesung(makeRequestTenant(store));
  const res = fakeRes();
  const out = await requireTenant(
    reqWith({ remoteAddress: "127.0.0.1", headers: {}, tenant: { tenantId: "B" } }),
    res,
  );
  assert.equal(out, "B");
  assert.equal(res.statusCode, null);
});

test("P3 fail-closed: VORHANDENE-aber-unbekannte Identitaet -> NIE realer Tenant", async () => {
  const store = makeStore({ "sub-real": "REAL" });
  const { requestTenant } = mitAufloesung(makeRequestTenant(store));
  for (const req of [
    reqWith({ auth: { sub: "ghost" }, remoteAddress: "203.0.113.7" }),
    reqWith({ remoteAddress: "127.0.0.1", headers: { "x-internal-identity": "ghost@x.test" } }),
  ]) {
    const out = await requestTenant(req);
    assert.equal(out, TENANT_REJECT, "unbekannte Identitaet -> REJECT");
    assert.notEqual(out, "REAL", "darf NIE auf einen realen Tenant fallen");
  }
});

test("Vertrags-Invariante: TENANT_REJECT ist nie gleich BOOTSTRAP_TENANT_ID", () => {
  assert.notEqual(TENANT_REJECT, BOOTSTRAP_TENANT_ID);
});
