import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeRequestTenant, TENANT_REJECT } from "../../src/kundenkonto/eingang.ts";
import { anmeldungsSpeicher, durchlaufen, mitAufloesung } from "../helpers/mandant-aufloesen.js";

const makeStore = (map = {}, optionen) => anmeldungsSpeicher(map, optionen);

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

const EXTERNE_ADRESSEN = ["203.0.113.7", "10.0.0.5"];
const UEBER_PROXY = { "x-forwarded-for": "203.0.113.9" };
const KUNDE = "B";
const ANMELDUNG = "alice@team.test";
const INTERNE_KOEPFE = [
  { kopf: "x-internal-identity", wert: ANMELDUNG, lookups: [ANMELDUNG] },
  { kopf: "x-internal-tenant", wert: KUNDE, lookups: [] },
];

const HERKUNFT = [
  ...LOCAL_ADDRS.flatMap((remoteAddress) => [
    { fall: `${remoteAddress} ohne X-Forwarded-For`, remoteAddress, headers: {}, erwartet: BOOTSTRAP_TENANT_ID },
    { fall: `${remoteAddress} mit X-Forwarded-For`, remoteAddress, headers: UEBER_PROXY, erwartet: TENANT_REJECT },
    { fall: `${remoteAddress} mit ungültiger CF-Connecting-IP`, remoteAddress, headers: { "cf-connecting-ip": "quatsch" }, erwartet: TENANT_REJECT },
  ]),
  ...EXTERNE_ADRESSEN.flatMap((remoteAddress) => [
    { fall: `${remoteAddress} ohne X-Forwarded-For`, remoteAddress, headers: {}, erwartet: TENANT_REJECT },
    { fall: `${remoteAddress} mit X-Forwarded-For`, remoteAddress, headers: UEBER_PROXY, erwartet: TENANT_REJECT },
  ]),
].map((zeile) => ({ ...zeile, lookups: [] }));

const MIT_INTERNEM_KOPF = INTERNE_KOEPFE.flatMap(({ kopf, wert, lookups }) => [
  ...LOCAL_ADDRS.flatMap((remoteAddress) => [
    { fall: `${kopf} von ${remoteAddress}`, remoteAddress, headers: { [kopf]: wert }, erwartet: KUNDE, lookups },
    { fall: `${kopf} von ${remoteAddress} mit X-Forwarded-For`, remoteAddress, headers: { [kopf]: wert, ...UEBER_PROXY }, erwartet: TENANT_REJECT, lookups: [] },
    { fall: `leerer ${kopf} von ${remoteAddress}`, remoteAddress, headers: { [kopf]: "" }, erwartet: BOOTSTRAP_TENANT_ID, lookups: [] },
    { fall: `${kopf} als Liste von ${remoteAddress}`, remoteAddress, headers: { [kopf]: [wert, "C"] }, erwartet: BOOTSTRAP_TENANT_ID, lookups: [] },
  ]),
  ...EXTERNE_ADRESSEN.map((remoteAddress) => ({
    fall: `gefaelschter ${kopf} von ${remoteAddress}`,
    remoteAddress,
    headers: { [kopf]: wert },
    erwartet: TENANT_REJECT,
    lookups: [],
  })),
]);

for (const { fall, remoteAddress, headers, erwartet, lookups } of [...HERKUNFT, ...MIT_INTERNEM_KOPF]) {
  test(`requestTenant ohne Anmeldung: ${fall} -> ${erwartet}`, async () => {
    const store = makeStore({ [ANMELDUNG]: KUNDE });
    const { requestTenant } = mitAufloesung(makeRequestTenant(store));
    assert.equal(await requestTenant(reqWith({ remoteAddress, headers })), erwartet);
    assert.deepEqual(store.calls, lookups, "nur eine vertraute Anmeldung wird nachgeschlagen");
  });
}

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

const ANFRAGEN_MIT_ANMELDUNG = [
  { weg: "sub im Token", anfrage: { auth: { sub: "user-1" } } },
  { weg: "x-internal-identity", anfrage: { remoteAddress: "127.0.0.1", headers: { "x-internal-identity": "user-1" } } },
];

for (const { weg, anfrage } of ANFRAGEN_MIT_ANMELDUNG) {
  test(`Mandant nicht lesbar (${weg}): 503, die Anfrage geht nicht weiter und bekommt nie einen Kunden`, async () => {
    const store = makeStore({ "user-1": "tenant-a" }, { lesefehler: new Error("Datenbank weg") });
    const { mandantAufloesen, requestTenant } = makeRequestTenant(store);
    const req = reqWith(anfrage);
    const { weiter, res } = await durchlaufen(mandantAufloesen, req);
    assert.equal(weiter, false, "die Anfrage erreicht keine Route");
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { error: "tenant_lookup_failed" });
    assert.equal(requestTenant(req), TENANT_REJECT, "nie ein Kunde, nie der Betreiber");
  });

  test(`Mandant ohne vorherige Aufloesung erfragt (${weg}): abgelehnt, nie der Betreiber`, () => {
    const store = makeStore({ "user-1": "tenant-a" });
    const { requestTenant } = makeRequestTenant(store);
    assert.equal(requestTenant(reqWith(anfrage)), TENANT_REJECT);
    assert.deepEqual(store.calls, [], "requestTenant selbst liest nichts");
  });
}

test("Vertrags-Invariante: TENANT_REJECT ist nie gleich BOOTSTRAP_TENANT_ID", () => {
  assert.notEqual(TENANT_REJECT, BOOTSTRAP_TENANT_ID);
});
