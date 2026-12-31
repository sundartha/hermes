import { test, before } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { makeDefaultState, requestNumber } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { applySchema, migrate } from "../../src/db/migrate.js";

const A = "tenant_a";
const CAPS = { maxNumbersPerTenant: 5 };

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

let makePgStore;
let makePgTestStore;
let legeNummernAn;
before(async () => {
  [{ makePgStore }, { makePgTestStore, legeNummernAn }] = await Promise.all([
    import("../../src/store/pg.js"),
    import("../pg-helpers.js"),
  ]);
});

test("requestNumber: ohne Land gilt Deutschland, eine Sprache trägt die Nummer nicht", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const res = requestNumber(s, { tenantId: BOOTSTRAP_TENANT_ID, ...CAPS });
  assert.equal(res.ok, true);
  assert.equal(res.wert.number.country, "DE");
  assert.equal("language" in res.wert.number, false);
});

test("requestNumber: explizites country (FR) landet auf der angefragten Nummer, language nicht", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const res = requestNumber(s, {
    tenantId: BOOTSTRAP_TENANT_ID,
    country: "FR",
    language: "fr",
    ...CAPS,
  });
  assert.equal(res.ok, true);
  assert.equal(res.wert.number.country, "FR");
  assert.equal("language" in res.wert.number, false);
  assert.equal(res.wert.number.e164, null, "provisioning ohne Kauf -> e164 null (Geo aendert das nicht)");
});

async function speicherMitKunde() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [A]);
  return store;
}

const geoVon = async (store, tenantId) => {
  const { country, timezone } = await store.kunde(tenantId);
  return { country, timezone };
};

test("setTenantGeo: ein Kunde ohne Land liest null; wer nur sein Land aendert, behaelt seine Zeitzone, und umgekehrt", async () => {
  const store = await speicherMitKunde();
  assert.deepEqual(await geoVon(store, A), { country: null, timezone: null }, "ohne Angabe kein geratenes Land");
  await store.setTenantGeo(A, { country: "FR" });
  assert.deepEqual(await geoVon(store, A), { country: "FR", timezone: null });
  await store.setTenantGeo(A, { timezone: "Europe/Paris" });
  assert.deepEqual(await geoVon(store, A), { country: "FR", timezone: "Europe/Paris" }, "country bleibt erhalten");
  await store.setTenantGeo(A, { country: "AT" });
  assert.deepEqual(await geoVon(store, A), { country: "AT", timezone: "Europe/Paris" }, "timezone bleibt erhalten");
});

test("setTenantGeo: fehlender Kunde wirft (fail-closed, kein stilles No-Op)", async () => {
  const store = await speicherMitKunde();
  await assert.rejects(store.setTenantGeo("ghost", { country: "FR" }), /nicht gefunden/);
});

test("pg: Number-Geo (country) ueberlebt Speichern + Neuoeffnen", async () => {
  const { db } = await makePgTestStore();
  await legeNummernAn(db, {
    numbers: [
      {
        id: "num_fr",
        e164: "+33999000111",
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        country: "FR",
      },
    ],
  });
  const reopened = await reopen(db);
  const num = (await reopened.nummernbildVon(BOOTSTRAP_TENANT_ID)).numbers.find((n) => n.id === "num_fr");
  assert.equal(num.country, "FR");
  assert.equal("language" in num, false);
});

test("pg: Bestands-Nummer ohne country/language (pre-migration) hydriert zu null, nicht undefined (R7)", async () => {
  const { db } = await makePgTestStore();
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1,$2,$3,'telnyx','active')`,
    ["num_legacy", BOOTSTRAP_TENANT_ID, "+15005550006"],
  );
  const reopened = await reopen(db);
  const num = (await reopened.nummernbildVon(BOOTSTRAP_TENANT_ID)).numbers.find((n) => n.id === "num_legacy");
  assert.equal(num.country, null, "fehlendes country -> null (kein undefined-Drift)");
  assert.equal("language" in num, false);
});

const LEGACY_TENANT = "t_legacy";
const LEGACY_US_E164 = "+12025550123";
const LEGACY_FR_E164 = "+33123456789";
const LEGACY_AT_E164 = "+436601234567";
const LEGACY_DE_E164 = "+4915112340001";

async function seedAndMigrate(numbers) {
  const conn = await neueTestdatenbank();
  await applySchema(conn);
  await conn.query(`INSERT INTO tenant (id, status, country) VALUES ($1, $2, 'DE')`, [
    LEGACY_TENANT,
    TENANT_STATUS.ACTIVE,
  ]);
  for (const n of numbers) {
    await conn.query(
      `INSERT INTO number (id, tenant_id, e164, provider, status, country)
       VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
      [n.id, LEGACY_TENANT, n.e164, n.country],
    );
  }
  await migrate(conn, LEGACY_TENANT);
  const rows = async () =>
    (await conn.query(`SELECT id, country FROM number ORDER BY id`)).rows;
  return { conn, rows };
}

test("Die Migration lässt das gespeicherte Land einer Nummer unverändert, auch wenn der Kunde ein anderes Land hat und auch beim zweiten Lauf", async () => {
  const { conn, rows } = await seedAndMigrate([
    { id: "num_at", e164: LEGACY_AT_E164, country: "AT" },
    { id: "num_fr", e164: LEGACY_FR_E164, country: "FR" },
    { id: "num_us", e164: LEGACY_US_E164, country: "US" },
  ]);
  const nach = await rows();
  assert.deepEqual(
    nach,
    [
      { id: "num_at", country: "AT" },
      { id: "num_fr", country: "FR" },
      { id: "num_us", country: "US" },
    ],
    "die Migration laesst das gespeicherte Land jeder Nummer unveraendert",
  );

  await migrate(conn, LEGACY_TENANT);
  assert.deepEqual(await rows(), nach, "zweiter Lauf aendert nichts (idempotent)");
});

test("Fehlt das Land, ergibt es sich aus der Vorwahl, ohne Nummer bleibt es leer", async () => {
  const { rows } = await seedAndMigrate([
    { id: "num_de_legacy", e164: LEGACY_DE_E164, country: null },
    { id: "num_ohne_did", e164: null, country: null },
  ]);
  assert.deepEqual(
    await rows(),
    [
      { id: "num_de_legacy", country: "DE" },
      { id: "num_ohne_did", country: null },
    ],
    "eine Bestandsnummer bekommt das Land ihrer Vorwahl, ein Eintrag ohne Nummer nicht das Land des Kunden",
  );
});

test("pg: ein Betreiber ohne Geo hat auch nach einem Neustart kein Land", async () => {
  const { db } = await makePgTestStore();
  const reopened = await reopen(db);
  assert.equal((await reopened.kunde(BOOTSTRAP_TENANT_ID)).country ?? null, null);
});
