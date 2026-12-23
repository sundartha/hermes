import test from "node:test";
import assert from "node:assert/strict";
import { requestNumberForPaidTenant } from "../../src/nummern/eingang.ts";
import { makeDefaultState, registerTenant, setTenantGeo, findTenant } from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { GLOBAL_CAP_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { kundeAnlegen, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { signaturKopf, stripeMeldungSenden } from "../helpers/stripe-meldung-an-route.js";

const HIGH = 100;
const SECRET = "whsec_bk3_test";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

test("BK3-T1 Aktivierung fragt genau eine Dry-Run-Nummer an", () => {
  const s = makeDefaultState();
  registerTenant(s, "t1", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t1", maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.status, NUMBER_STATUS.PROVISIONING);
  assert.equal(s.numbers.filter((n) => n.tenantId === "t1").length, 1);
});

test("BK3 Tenant ohne Geo -> Kaufland immer US ueber kauflandFuer", () => {
  const s = makeDefaultState();
  registerTenant(s, "t_us", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t_us", maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US");
});

test("BK3 Webhook-/Aktivierungspfad legt die Nummer ohne Sprache an (ex DID-03)", () => {
  const s = makeDefaultState();
  registerTenant(s, "t_us_lang", {});
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_us_lang",
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal("language" in r.wert.number, false);
});

test("BK3 Tenant mit Geo DE -> Kaufland immer US ueber kauflandFuer, Sprache bleibt am Herkunftsland (DE)", () => {
  const s = makeDefaultState();
  registerTenant(s, "t_force", {});
  setTenantGeo(s, "t_force", { country: "DE" });
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_force",
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US", "Kaufland ist US ueber kauflandFuer");
  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});

test("requestNumberForPaidTenant: Tenant MIT Geo DE -> Sprache 'de'", () => {
  const s = makeDefaultState();
  registerTenant(s, "t_geo_de", {});
  setTenantGeo(s, "t_geo_de", { country: "DE" });
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_geo_de",
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});

test("BK3-T2 zweiter Trigger -> already_provisioned, weiterhin eine Nummer", () => {
  const s = makeDefaultState();
  registerTenant(s, "t2", {});
  const opts = { tenantId: "t2", maxNumbers: HIGH, maxNumbersPerTenant: HIGH };
  assert.equal(requestNumberForPaidTenant(s, opts).ok, true);
  const second = requestNumberForPaidTenant(s, opts);
  assert.equal(second.ok, false);
  assert.equal(second.fehler, "already_provisioned");
  assert.equal(s.numbers.filter((n) => n.tenantId === "t2").length, 1);
});

test("BK3-T3 Cap blockt: keine Nummer, Grund tenant_cap", () => {
  const s = makeDefaultState();
  registerTenant(s, "t3", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t3", maxNumbers: HIGH, maxNumbersPerTenant: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.fehler, "tenant_cap");
  assert.equal(s.numbers.filter((n) => n.tenantId === "t3").length, 0);
});

test("BK3-T3b global cap -> global_cap, keine Nummer", () => {
  const s = makeDefaultState();
  registerTenant(s, "t3b", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t3b", maxNumbers: 0, maxNumbersPerTenant: HIGH });
  assert.equal(r.fehler, "global_cap");
  assert.equal(s.numbers.length, 0);
  assert.equal(findTenant(s, "t3b").numberProvisionSkipReason, GLOBAL_CAP_REASON);
});

test("BK3 Tenant ohne Abo -> fehler tenant_inactive, keine Nummer", () => {
  const s = makeDefaultState();
  registerTenant(s, "t_ohne_abo", {}).status = "suspended";
  const r = requestNumberForPaidTenant(s, { tenantId: "t_ohne_abo", maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.deepEqual(r, { ok: false, fehler: "tenant_inactive" });
  assert.deepEqual(s.numbers, []);
});

test("BK3-T4 signierter active-Webhook -> eine Dry-Run-Nummer, Retry idempotent", async (t) => {
  const { store } = await makePgTestStore();
  const s = store.load();
  registerTenant(s, "t4", {});
  store.save();
  await store.drainFlushes();
  await kundeAnlegen(store, "t4", "cus_t4");
  const body = JSON.stringify({
    type: "customer.subscription.created",
    data: { object: { id: "sub_4", customer: "cus_t4" } },
  });

  const provision = async (tenant) => {
    const r = requestNumberForPaidTenant(s, { tenantId: tenant, maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
    return r.ok ? { ok: true, wert: { ...r.wert } } : { ok: false, fehler: r.fehler };
  };
  const abos = [stripeAbo({ id: "sub_4" })];
  const falsch = await stripeMeldungSenden(t, { store, koerper: body, kopf: signaturKopf(body, { geheimnis: SECRET }), abos, provision });
  assert.equal(falsch.statusCode, HTTP_BAD_REQUEST, "eine mit fremdem Geheimnis signierte Meldung wird abgewiesen");
  assert.deepEqual(falsch.body, { error: "invalid_signature" });
  assert.equal(s.numbers.filter((n) => n.tenantId === "t4").length, 0, "die abgewiesene Meldung kauft keine Nummer");

  const erste = await stripeMeldungSenden(t, { store, koerper: body, abos, provision });
  assert.equal(erste.statusCode, HTTP_OK);
  assert.deepEqual(erste.body, { received: true }, "die gültig signierte Meldung wird angenommen");
  await stripeMeldungSenden(t, { store, koerper: body, abos, provision });
  assert.equal(s.numbers.filter((n) => n.tenantId === "t4").length, 1, "Retry kauft nicht doppelt");
  assert.equal(s.numbers[0].status, NUMBER_STATUS.PROVISIONING);
});
