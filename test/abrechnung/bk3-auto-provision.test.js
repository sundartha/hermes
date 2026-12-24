import test from "node:test";
import assert from "node:assert/strict";
import { requestNumberForPaidTenant } from "../../src/nummern/eingang.ts";
import { makeDefaultState, registerTenant } from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { GLOBAL_CAP_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { legeMandantAn, makePgTestStore, nummernIn } from "../pg-helpers.js";
import { kundeAnlegen, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { anstossImProbelauf } from "../helpers/anstoss-im-probelauf.js";
import { signaturKopf, stripeMeldungSenden } from "../helpers/stripe-meldung-an-route.js";

const HIGH = 100;
const SECRET = "whsec_bk3_test";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

test("BK3-T1 Aktivierung fragt genau eine Dry-Run-Nummer an", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t1", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t1", tenantCountry: null, maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.status, NUMBER_STATUS.PROVISIONING);
  assert.equal(r.wert.number.tenantId, "t1");
});

test("BK3 Tenant ohne Geo -> Kaufland immer US ueber kauflandFuer", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_us", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t_us", tenantCountry: null, maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US");
});

test("BK3 Webhook-/Aktivierungspfad legt die Nummer ohne Sprache an (ex DID-03)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_us_lang", {});
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_us_lang",
    tenantCountry: null,
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal("language" in r.wert.number, false);
});

test("BK3 Tenant mit Geo DE -> Kaufland immer US ueber kauflandFuer, Sprache bleibt am Herkunftsland (DE)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_force", {});
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_force",
    tenantCountry: "DE",
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal(r.wert.number.country, "US", "Kaufland ist US ueber kauflandFuer");
  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});

test("requestNumberForPaidTenant: Tenant MIT Geo DE -> Sprache 'de'", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_geo_de", {});
  const r = requestNumberForPaidTenant(s, {
    tenantId: "t_geo_de",
    tenantCountry: "DE",
    maxNumbers: HIGH,
    maxNumbersPerTenant: HIGH,
  });
  assert.equal(r.ok, true);
  assert.equal("language" in r.wert.number, false, "die Nummer traegt keine Sprache");
});

test("BK3-T2 zweiter Trigger -> already_provisioned", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t2", {});
  const opts = { tenantId: "t2", tenantCountry: null, maxNumbers: HIGH, maxNumbersPerTenant: HIGH };
  const erster = requestNumberForPaidTenant(s, opts);
  assert.equal(erster.ok, true);
  assert.deepEqual(requestNumberForPaidTenant({ ...s, numbers: [erster.wert.number] }, opts), { ok: false, fehler: "already_provisioned" });
});

test("BK3-T3 Cap blockt: keine Nummer, Grund tenant_cap", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t3", {});
  const r = requestNumberForPaidTenant(s, { tenantId: "t3", tenantCountry: null, maxNumbers: HIGH, maxNumbersPerTenant: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.fehler, "tenant_cap");
  assert.equal(s.numbers.filter((n) => n.tenantId === "t3").length, 0);
});

test("BK3-T3b global cap -> global_cap mit Vermerk am Mandanten, keine Nummer", async () => {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, "t3b");
  assert.deepEqual(await anstossImProbelauf(store, { maxNumbers: 0 })("t3b"), { ok: false, fehler: GLOBAL_CAP_REASON });
  await store.drainFlushes();
  assert.deepEqual(await nummernIn(db), []);
  const { rows } = await db.query("SELECT number_provision_skip_reason AS grund FROM tenant WHERE id = 't3b'");
  assert.equal(rows[0].grund, GLOBAL_CAP_REASON);
});

test("BK3 Tenant ohne Abo -> fehler tenant_inactive, keine Nummer", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "t_ohne_abo", {}).status = "suspended";
  const r = requestNumberForPaidTenant(s, { tenantId: "t_ohne_abo", tenantCountry: null, maxNumbers: HIGH, maxNumbersPerTenant: HIGH });
  assert.deepEqual(r, { ok: false, fehler: "tenant_inactive" });
  assert.deepEqual(s.numbers, []);
});

test("BK3-T4 signierter active-Webhook -> eine Dry-Run-Nummer, Retry idempotent", async (t) => {
  const { store, db } = await makePgTestStore();
  const s = store.load();
  registerTenant(s, "t4", {});
  store.save();
  await store.drainFlushes();
  await kundeAnlegen(store, "t4", "cus_t4");
  const body = JSON.stringify({
    type: "customer.subscription.created",
    data: { object: { id: "sub_4", customer: "cus_t4" } },
  });

  const provision = anstossImProbelauf(store);
  const abos = [stripeAbo({ id: "sub_4" })];
  const falsch = await stripeMeldungSenden(t, { store, koerper: body, kopf: signaturKopf(body, { geheimnis: SECRET }), abos, provision });
  assert.equal(falsch.statusCode, HTTP_BAD_REQUEST, "eine mit fremdem Geheimnis signierte Meldung wird abgewiesen");
  assert.deepEqual(falsch.body, { error: "invalid_signature" });
  assert.deepEqual(await nummernIn(db), [], "die abgewiesene Meldung kauft keine Nummer");

  const erste = await stripeMeldungSenden(t, { store, koerper: body, abos, provision });
  assert.equal(erste.statusCode, HTTP_OK);
  assert.deepEqual(erste.body, { received: true }, "die gültig signierte Meldung wird angenommen");
  await stripeMeldungSenden(t, { store, koerper: body, abos, provision });
  assert.deepEqual((await nummernIn(db)).map(({ status }) => status), [NUMBER_STATUS.PROVISIONING], "Retry kauft nicht doppelt");
});
