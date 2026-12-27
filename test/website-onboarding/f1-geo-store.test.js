import { test, before } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makeDefaultState, requestNumber } from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { DEFAULT_COUNTRY } from "../../src/begriffe/sprache-zeit.ts";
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
let defaultSettings;
before(async () => {
  [{ makePgStore }, { makePgTestStore, legeNummernAn }, { defaultSettings }] = await Promise.all([
    import("../../src/store/pg.js"),
    import("../pg-helpers.js"),
    import("../../src/store/eingang.js"),
  ]);
});

test("defaultSettings() traegt kein language", () => {
  assert.equal("language" in defaultSettings(), false);
  assert.equal(DEFAULT_COUNTRY, "DE");
});

const einstellungenVon = async (store) => (await store.kunde(BOOTSTRAP_TENANT_ID)).settings;

test("LANG-19 - updateSettings nimmt language='EN' nicht an", async () => {
  const { store } = await makePgTestStore();
  const res = await store.updateSettings(BOOTSTRAP_TENANT_ID, { language: "EN" });
  assert.deepEqual(res.changed, []);
  assert.equal("language" in (await einstellungenVon(store)), false);
});

test("updateSettings: language in jeder Form wird nicht uebernommen", async () => {
  const { store } = await makePgTestStore();
  for (const wert of ["fr", "", null, "Deutsch bitte", "xx"]) {
    assert.deepEqual((await store.updateSettings(BOOTSTRAP_TENANT_ID, { language: wert })).changed, []);
  }
  assert.equal("language" in (await einstellungenVon(store)), false);
});

test("requestNumber: Default-Geo = DE/de", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const res = requestNumber(s, { tenantId: BOOTSTRAP_TENANT_ID, ...CAPS });
  assert.equal(res.ok, true);
  assert.equal(res.wert.number.country, DEFAULT_COUNTRY);
  assert.equal("language" in res.wert.number, false);
});

test("requestNumber: country=FR ohne language -> keine Sprache an der Nummer", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const res = requestNumber(s, { tenantId: BOOTSTRAP_TENANT_ID, country: "FR", ...CAPS });
  assert.equal(res.ok, true);
  assert.equal(res.wert.number.country, "FR");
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

test("setTenantGeo: Owner ohne Geo-Patch bleibt unveraendert (kein leeres Feld)", async () => {
  const store = await speicherMitKunde();
  const vorher = await geoVon(store, BOOTSTRAP_TENANT_ID);
  await store.setTenantGeo(BOOTSTRAP_TENANT_ID, {});
  assert.deepEqual(await geoVon(store, BOOTSTRAP_TENANT_ID), vorher, "leerer Patch aendert nichts");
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
  const conn = await neuePglite();
  await applySchema(conn);
  await conn.query(`INSERT INTO tenant (id, status) VALUES ($1, $2)`, [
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

test("GAP-34 (SOLL, rot) - die Migration zieht die Nummernsprache auf das Land der Nummer nach, ohne Kollateralschaden, idempotent", async () => {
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
    "die franzoesische und die US-Zeile sprechen weiter Deutsch, weil es keinen Backfill gibt - " +
      "AT ist die Gegenprobe gegen Kollateralschaden",
  );

  await migrate(conn, LEGACY_TENANT);
  assert.deepEqual(await rows(), nach, "zweiter Lauf aendert nichts (idempotent)");
});

test("GAP-34 (SOLL, rot) - fehlendes Land wird aus der DID-Vorwahl abgeleitet, ohne Vorwahl bleibt es leer (E2: kein Raten)", async () => {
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
    "eine Bestandsnummer mit eindeutiger Vorwahl bleibt ohne Land - und eine ohne Vorwahl darf keines bekommen",
  );
});

test("Geo-Backfill Regression (Review-Blocker R1 zu GAP-34) - Kauf-Land US ueberstimmt NICHT die Sprache eines deutschen Tenants", async () => {
  const conn = await neuePglite();
  await applySchema(conn);
  await conn.query(
    `INSERT INTO tenant (id, status, country) VALUES ($1, $2, $3)`,
    [LEGACY_TENANT, TENANT_STATUS.ACTIVE, "DE"],
  );
  await conn.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, country)
     VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    ["num_forced_us", LEGACY_TENANT, LEGACY_US_E164, "US"],
  );
  await migrate(conn, LEGACY_TENANT);
  const { rows } = await conn.query(
    `SELECT id, country FROM number WHERE id = 'num_forced_us'`,
  );
  assert.deepEqual(
    rows,
    [{ id: "num_forced_us", country: "US" }],
    "Kauf-Land bleibt US",
  );
});

test("pg: setTenantGeo ueberlebt einen Neustart", async () => {
  const { store, db } = await makePgTestStore();
  await store.setTenantGeo(BOOTSTRAP_TENANT_ID, { country: "FR" });
  const reopened = await reopen(db);
  assert.equal((await reopened.kunde(BOOTSTRAP_TENANT_ID)).country, "FR");
});

test("pg: ein Betreiber ohne Geo hat auch nach einem Neustart kein Land", async () => {
  const { db } = await makePgTestStore();
  const reopened = await reopen(db);
  assert.equal((await reopened.kunde(BOOTSTRAP_TENANT_ID)).country ?? null, null);
});

test("pg: frische settings tragen kein language", async () => {
  const { store } = await makePgTestStore();
  assert.equal("language" in (await einstellungenVon(store)), false);
});

test("pg: updateSettings nimmt language nicht an", async () => {
  const { store, db } = await makePgTestStore();
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, { language: "fr" });
  assert.deepEqual(changed, []);
  const reopened = await reopen(db);
  assert.equal("language" in (await einstellungenVon(reopened)), false);
});

test("pg: doppelter applySchema/init bleibt fehlerfrei (idempotente ADD COLUMN IF NOT EXISTS)", async () => {
  const db = await neuePglite();
  await reopen(db);
  const second = await reopen(db);
  assert.equal("language" in (await einstellungenVon(second)), false);
});
