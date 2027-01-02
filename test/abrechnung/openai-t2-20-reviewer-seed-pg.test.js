import test from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import {
  REVIEWER_SEED_CALLS,
  applyReviewerSeedAndPersist,
  reviewerSeedEndedAtIso,
} from "../../scripts/lib/reviewer-demo-seed.mjs";
import {
  expectedSchemaColumns,
  openPgStoreWithoutMigration,
  schemaDifferences,
} from "../../scripts/lib/pg-schema-abgleich.mjs";

const REVIEWER_TENANT = "tenant_reviewer_pg";
const SEED_CALL_COUNT = REVIEWER_SEED_CALLS.length;
const SEED_ITEM_COUNT = REVIEWER_SEED_CALLS.flatMap((entry) => entry.actionItems).length;
const SEED_SUMMARIES = new Set(REVIEWER_SEED_CALLS.map((entry) => entry.summary));
const HEARTBEAT_AUS_H = 0;
const BELEG_FENSTER_MS = 7 * 24 * 60 * 60 * 1000;
const ENDED_AT = reviewerSeedEndedAtIso({
  nowMs: Date.now(),
  belegFensterMs: BELEG_FENSTER_MS,
  heartbeatFensterH: HEARTBEAT_AUS_H,
});

const STAMMDATEN = ["ownerName", "firstName", "country", "timezone", "privateNumber"];

async function tenantRow(db, store) {
  const { rows } = await db.query("SELECT status, idp_subject FROM tenant WHERE id = $1", [REVIEWER_TENANT]);
  const kunde = await store.kunde(REVIEWER_TENANT);
  const { felder: abo } = await store.aboGelesen(REVIEWER_TENANT);
  return { ...rows[0], ...abo, ...Object.fromEntries(STAMMDATEN.map((feld) => [feld, kunde[feld]])) };
}

async function seededStore() {
  const { store, runner, db } = await makePgTestStore();
  await legeMandantAn(store, REVIEWER_TENANT, {
    firstName: "Reviewer",
    ownerName: "Reviewer",
    idpSubject: "reviewer-sub-pg",
  });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  await store.setKycLevel(REVIEWER_TENANT, "card");
  await store.setTenantSubscription(REVIEWER_TENANT, {
    subscriptionId: "sub_reviewer_pg",
    planSlug: "starter",
  });
  return { store, runner, db };
}

async function reopen(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

test("Reviewer-Seed pg: Zeilen ueberleben Flush + Neu-Hydrierung, Mandant unveraendert, idempotent", async () => {
  const { store, runner, db } = await seededStore();
  const rowBefore = await tenantRow(db, store);
  assert.equal(rowBefore.kycLevel, "card", "Abo/KYC steht vor dem Seed in der Zeile");
  assert.equal(rowBefore.stripeSubscriptionId, "sub_reviewer_pg");

  assert.deepEqual(await applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT), {
    callsCreated: SEED_CALL_COUNT,
    itemsCreated: SEED_ITEM_COUNT,
  });

  const fresh = await reopen(runner);
  const { calls, actionItems } = await fresh.exportTenantDataGelesen(REVIEWER_TENANT);
  assert.equal(calls.length, SEED_CALL_COUNT);
  for (const call of calls) {
    assert.equal(call.direction, "inbound");
    assert.equal(call.status, "completed");
    assert.equal(call.answeredAt ?? null, null);
    assert.equal(call.endedAt, ENDED_AT, "vordatiertes endedAt ueberlebt den Flush");
    assert.ok(SEED_SUMMARIES.has(call.summary));
  }
  assert.equal(actionItems.filter((item) => !item.done).length, SEED_ITEM_COUNT);
  assert.deepEqual(await tenantRow(db, fresh), rowBefore, "Mandanten-Zeile inkl. Abo/KYC unveraendert");

  assert.deepEqual(await applyReviewerSeedAndPersist(fresh, REVIEWER_TENANT, ENDED_AT), {
    callsCreated: 0,
    itemsCreated: 0,
  });
  assert.equal(
    (await fresh.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID)).calls.length,
    0,
    "Betreiber ohne Seed-Zeilen",
  );
});

test("Reviewer-Seed pg: Sind die Beispielanrufe nach 30 Tagen geloescht, legt ein erneuter Lauf sie mit allen offenen Aufgaben neu an", async () => {
  const { store, db } = await seededStore();
  const vor31Tagen = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  await applyReviewerSeedAndPersist(store, REVIEWER_TENANT, vor31Tagen);
  await store.pruneOldData(30, 30);
  const gespeichert = await db.query(
    `SELECT (SELECT count(*)::int FROM call WHERE tenant_id = $1) AS anrufe,
            (SELECT count(*)::int FROM action_item WHERE tenant_id = $1) AS aufgaben`,
    [REVIEWER_TENANT],
  );
  assert.deepEqual(gespeichert.rows, [{ anrufe: 0, aufgaben: 4 }], "Ausgangslage: Anrufe geloescht, Aufgaben noch da");

  const angelegt = await applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT);

  const { calls, actionItems } = await store.anrufeFuerAnsicht(REVIEWER_TENANT);
  const offeneAufgaben = calls.map(({ id, from }) => [
    from,
    actionItems.filter((item) => item.callId === id && !item.done).map(({ text }) => text).sort(),
  ]);
  assert.deepEqual(
    { angelegt, offeneAufgaben: Object.fromEntries(offeneAufgaben) },
    {
      angelegt: { callsCreated: 3, itemsCreated: 4 },
      offeneAufgaben: {
        "+12025550142": ["Confirm the new dental check-up time for Thursday afternoon."],
        "+12025550187": ["Pick up the bike from the repair shop before 6 pm."],
        "+12025550163": [
          "Bring gardening gloves to the cleanup.",
          "Reply to the neighbor about joining the garden cleanup on Saturday.",
        ],
      },
    },
  );
});

test("Reviewer-Seed pg: Betreiber-, unbekannter Mandant und fehlender Ende-Zeitpunkt werden verweigert, nichts geschrieben", async () => {
  const { store, db } = await seededStore();
  const anzahlAnrufe = async () => {
    await store.schreibvorgaengeAbwarten();
    return (await db.query("SELECT id FROM call")).rows.length;
  };
  const callsBefore = await anzahlAnrufe();
  await assert.rejects(applyReviewerSeedAndPersist(store, BOOTSTRAP_TENANT_ID, ENDED_AT), /Betreiber/);
  await assert.rejects(applyReviewerSeedAndPersist(store, "tenant_unbekannt", ENDED_AT), /unbekannt/);
  await assert.rejects(applyReviewerSeedAndPersist(store, "", ENDED_AT), /Mandanten-Kennung fehlt/);
  await assert.rejects(applyReviewerSeedAndPersist(store, REVIEWER_TENANT), /Ende-Zeitpunkt/);
  assert.equal(await anzahlAnrufe(), callsBefore);
});

const SEED_ROLE = "seed_role";
const DDL_ANWEISUNG = /^\s*(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMENT)\b/i;
const SCHEMA_SNAPSHOT_SQL = [
  `SELECT table_name, column_name, data_type, is_nullable, column_default
     FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY 1, 2`,
  "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() ORDER BY 1",
  `SELECT tablename, policyname, qual, with_check FROM pg_policies
     WHERE schemaname = current_schema() ORDER BY 1, 2`,
  `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
     WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' ORDER BY 1`,
  "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1",
];
const DATA_SNAPSHOT_SQL = ["tenant", "call", "action_item", "settings", "usage"].map(
  (table) => `SELECT * FROM ${table} ORDER BY 1`,
);

const snapshot = (db, statements) =>
  Promise.all(statements.map(async (sql) => (await db.query(sql)).rows));

function recordingRunner(db) {
  const log = { exec: [], query: [] };
  const client = {
    query: (text, params) => {
      log.query.push(text);
      return db.query(text, params);
    },
    exec: (sql) => {
      log.exec.push(sql);
      return db.exec(sql);
    },
  };
  return { runner: { withClient: (fn) => fn(client) }, log };
}

const ddlStatements = (log) => [
  ...log.exec,
  ...log.query.filter((text) => DDL_ANWEISUNG.test(text)),
];

const EXPECTED_SCHEMA = await expectedSchemaColumns(process.env[POSTGRES_VARIABLE]);

test("Reviewer-Seed pg ohne Migration: Fehlt in der Zieldatenbank eine Spalte, bricht das Skript ab, ohne Schema oder Daten zu aendern", async () => {
  const { db } = await seededStore();
  await db.exec("ALTER TABLE call DROP COLUMN inbox_seen_at");
  const schemaBefore = await snapshot(db, SCHEMA_SNAPSHOT_SQL);
  const dataBefore = await snapshot(db, DATA_SNAPSHOT_SQL);
  const { runner } = recordingRunner(db);

  await assert.rejects(openPgStoreWithoutMigration(runner, EXPECTED_SCHEMA), /fehlt: call\.inbox_seen_at; unbekannt: -\).*Nichts geschrieben/s);

  assert.deepEqual(await snapshot(db, SCHEMA_SNAPSHOT_SQL), schemaBefore, "Schema gleich");
  assert.deepEqual(await snapshot(db, DATA_SNAPSHOT_SQL), dataBefore, "nichts geschrieben");
});

async function restrictToSeedRole(db) {
  await db.exec(
    `CREATE ROLE ${SEED_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
     GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${SEED_ROLE};
     GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${SEED_ROLE};
     SET ROLE ${SEED_ROLE};`,
  );
}

async function openAsScript(db) {
  const { runner, log } = recordingRunner(db);
  return { store: await openPgStoreWithoutMigration(runner, EXPECTED_SCHEMA), log };
}

test("Reviewer-Seed pg ohne Migration: passendes Schema -> Seed ueber RLS, idempotent, keine DDL", async () => {
  const { db, store: bootStore } = await seededStore();
  const rowBefore = await tenantRow(db, bootStore);
  const schemaBefore = await snapshot(db, SCHEMA_SNAPSHOT_SQL);
  await restrictToSeedRole(db);

  const first = await openAsScript(db);
  assert.deepEqual(await applyReviewerSeedAndPersist(first.store, REVIEWER_TENANT, ENDED_AT), {
    callsCreated: SEED_CALL_COUNT,
    itemsCreated: SEED_ITEM_COUNT,
  });
  const second = await openAsScript(db);
  const { calls } = await second.store.exportTenantDataGelesen(REVIEWER_TENANT);
  assert.deepEqual(
    calls.map(({ status, endedAt }) => ({ status, endedAt })),
    REVIEWER_SEED_CALLS.map(() => ({ status: "completed", endedAt: ENDED_AT })),
    "jeder Beispielanruf ist mit dem vorgegebenen Ende beendet",
  );
  assert.deepEqual(
    await tenantRow(db, second.store),
    rowBefore,
    "Mandanten-Zeile inkl. Abo/KYC unveraendert",
  );
  assert.deepEqual(await applyReviewerSeedAndPersist(second.store, REVIEWER_TENANT, ENDED_AT), {
    callsCreated: 0,
    itemsCreated: 0,
  });
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  const visible = await db.query(`SELECT id FROM call WHERE tenant_id = $1`, [REVIEWER_TENANT]);
  assert.equal(visible.rows.length, 0, "RLS greift: unter fremder GUC unsichtbar");
  assert.deepEqual([...ddlStatements(first.log), ...ddlStatements(second.log)], []);
  await db.exec("RESET ROLE");
  assert.deepEqual(await snapshot(db, SCHEMA_SNAPSHOT_SQL), schemaBefore, "Schema gleich");
});

test("Reviewer-Seed pg: gescheiterter Flush endet als Fehler statt als 'angelegt'", async () => {
  const { db } = await seededStore();
  await db.exec(
    `CREATE FUNCTION seed_flush_sperre() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'Flush absichtlich gesperrt'; END $$ LANGUAGE plpgsql;
     CREATE TRIGGER seed_flush_sperre BEFORE INSERT ON call
       FOR EACH ROW EXECUTE FUNCTION seed_flush_sperre();`,
  );
  const { store } = await openAsScript(db);

  await assert.rejects(
    applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT),
    /Flush absichtlich gesperrt/,
  );
  const rows = await db.query(`SELECT id FROM call WHERE tenant_id = $1`, [REVIEWER_TENANT]);
  assert.equal(rows.rows.length, 0, "Transaktion zurueckgerollt");
});

test("Reviewer-Seed pg: Schema-Vergleich - fehlend, unbekannt, fremde Tabellen bleiben aussen vor", () => {
  const expected = new Map([["call", new Set(["id", "summary"])]]);
  const actual = new Map([
    ["call", new Set(["id", "neu"])],
    ["fremde_tabelle", new Set(["x"])],
  ]);
  assert.deepEqual(schemaDifferences(expected, actual), {
    missing: ["call.summary"],
    unknown: ["call.neu"],
  });
  assert.deepEqual(schemaDifferences(expected, new Map()), { missing: ["call"], unknown: [] });
});
