import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseTenantNumbersOnErase } from "../../src/nummern/eingang.ts";
import { tenantNumbersForErase } from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner } from ".././helpers.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const NON_TELNYX_PROVIDER = "altanbieter";

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});
const fakeLogger = () => ({ log: () => {}, warn: () => {} });
const http = (status) => Object.assign(new Error(`HTTP ${status}`), { providerStatus: status });

const seed = (over = {}) => ({
  tenants: [{ id: "t1" }],
  numbers: [
    {
      id: "n1",
      tenantId: "t1",
      status: NUMBER_STATUS.ACTIVE,
      provider: PROVIDER.TELNYX,
      providerNumberId: "ext_1",
      e164: "+493012345",
    },
  ],
  numberAssignments: [{ id: "a1", numberId: "n1", tenantId: "t1", assignedAt: "x", releasedAt: null }],
  calls: [],
  platformNumberUse: [],
  ...over,
});

test("(1) Selektor: active+telnyx des Tenants ja, alles andere nein", () => {
  const s = seed({
    numbers: [
      { id: "n1", tenantId: "t1", status: NUMBER_STATUS.ACTIVE, provider: PROVIDER.TELNYX },
      { id: "n2", tenantId: "t1", status: NUMBER_STATUS.PROVISIONING, provider: PROVIDER.TELNYX },
      { id: "n3", tenantId: "t1", status: NUMBER_STATUS.RELEASED, provider: PROVIDER.TELNYX },
      { id: "n4", tenantId: "t1", status: NUMBER_STATUS.ACTIVE, provider: NON_TELNYX_PROVIDER },
      { id: "n5", tenantId: "t2", status: NUMBER_STATUS.ACTIVE, provider: PROVIDER.TELNYX },
    ],
  });
  const result = tenantNumbersForErase(s, "t1");
  assert.deepEqual(
    result.release.map((n) => n.id),
    ["n1"],
  );
  assert.equal(result.hold.length, 0);
});

const NUMMER_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id)
  VALUES ($1, $2, $3, $4, 'active', $5)`;

async function datenbankMit(nummern = [{ id: "n1", tenantId: "t1", provider: PROVIDER.TELNYX, providerNumberId: "ext_1", e164: "+493012345" }]) {
  const { store, db } = await makePgTestStore();
  for (const tenantId of new Set(["t1", ...nummern.map((nummer) => nummer.tenantId)])) await legeMandantAn(store, tenantId);
  for (const { id, tenantId, provider, providerNumberId, e164 } of nummern) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
    await db.query(NUMMER_SQL, [id, tenantId, e164 ?? `+4930123${id.slice(1)}9`, provider, providerNumberId]);
  }
  await store.init();
  const status = async (id) => {
    const [zeile] = (await db.query("SELECT status FROM number WHERE id = $1", [id])).rows;
    return zeile.status;
  };
  return { store, status };
}

const freigeben = (store, provisioner, audit) =>
  releaseTenantNumbersOnErase({ store, provisioner, audit, logger: fakeLogger(), tenantId: "t1" });

test("(2) Happy: 1 active telnyx -> released in der Datenbank, Audit konsistent (actor=erase)", async () => {
  const { store, status } = await datenbankMit();
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const result = await freigeben(store, prov, audit);
  assert.deepEqual(result, { released: 1, aborted: 0 });
  assert.ok(prov.log.includes("release:ext_1"));
  assert.equal(await status("n1"), NUMBER_STATUS.RELEASED);
  const rec = audit.records.find((r) => r.action === "did_released");
  assert.ok(rec);
  assert.equal(rec.actorSub, "system:erase-release");
});

test("(3) non-telnyx bleibt unangetastet", async () => {
  const { store, status } = await datenbankMit([{ id: "n1", tenantId: "t1", provider: NON_TELNYX_PROVIDER, providerNumberId: "ext_1" }]);
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const result = await freigeben(store, prov, audit);
  assert.deepEqual(result, { released: 0, aborted: 0 });
  assert.deepEqual(prov.log, []);
  assert.equal(await status("n1"), NUMBER_STATUS.ACTIVE);
  assert.ok(!audit.records.some((r) => r.action === "did_released"));
});

test("(4) doppelter Erase idempotent: 2. Lauf findet keine Kandidaten mehr", async () => {
  const { store } = await datenbankMit();
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const first = await freigeben(store, prov, audit);
  assert.equal(first.released, 1);
  const second = await freigeben(store, prov, audit);
  assert.deepEqual(second, { released: 0, aborted: 0 });
  assert.deepEqual(prov.log, ["release:ext_1"]);
});

test("(5) 404 = Konvergenz: bereits bei Telnyx geloescht zaehlt als Erfolg", async () => {
  const { store, status } = await datenbankMit();
  const prov = fakeProvisioner({
    releaseNumber: async () => {
      throw http(404);
    },
  });
  const audit = fakeAudit();
  const result = await freigeben(store, prov, audit);
  assert.equal(result.released, 1);
  assert.equal(await status("n1"), NUMBER_STATUS.RELEASED);
  assert.ok(audit.records.some((r) => r.action === "did_released"));
});

test("(6) harter Provider-Fehler (500): Nummer bleibt active, kein Divergenz-Orphan", async () => {
  const { store, status } = await datenbankMit();
  const prov = fakeProvisioner({
    releaseNumber: async () => {
      throw http(500);
    },
  });
  const audit = fakeAudit();
  const result = await freigeben(store, prov, audit);
  assert.deepEqual(result, { released: 0, aborted: 1 });
  assert.equal(await status("n1"), NUMBER_STATUS.ACTIVE);
  assert.ok(
    audit.records.some((r) => r.action === "did_release_aborted" && r.detail.includes("grund=provider_error")),
  );
});

test("(7) cross-tenant-dicht: nur der Ziel-Tenant wird freigegeben", async () => {
  const { store, status } = await datenbankMit([
    { id: "n1", tenantId: "t1", provider: PROVIDER.TELNYX, providerNumberId: "ext_1" },
    { id: "n2", tenantId: "t2", provider: PROVIDER.TELNYX, providerNumberId: "ext_2" },
  ]);
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const result = await freigeben(store, prov, audit);
  assert.equal(result.released, 1);
  assert.deepEqual(prov.log, ["release:ext_1"]);
  assert.equal(await status("n1"), NUMBER_STATUS.RELEASED);
  assert.equal(await status("n2"), NUMBER_STATUS.ACTIVE);
});
