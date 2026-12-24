import { createHash } from "node:crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { BOOTSTRAP_TENANT_ID, TENANT_STATUS } from "../begriffe/mandant.ts";
import { countryForE164 } from "../begriffe/rufnummern.ts";
import { DEFAULT_GREETING } from "../i18n/locales.ts";
import { periodStartFromEnd } from "../begriffe/period.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { jetztDatum, jetztMs, schlafe } from "../utils/zeitquelle.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OHNE_TRANSAKTION_ENDUNG = "_ohne_transaktion.sql";

const TAKEOVER_LOCK_TIMEOUT = "2s";

const MIGRATIONSORDNER = path.join(__dirname, "migrations");
const MIGRATIONSNAME = /^(\d{4}|\d{14})_[a-z0-9_]+\.sql$/;

function migrationenLesen(ordner) {
  const dateien = fs.readdirSync(ordner, { withFileTypes: true })
    .filter((eintrag) => !eintrag.isDirectory() && /\.sql$/i.test(eintrag.name))
    .map((eintrag) => eintrag.name);
  const nachVersion = new Map();
  for (const name of dateien) {
    const treffer = MIGRATIONSNAME.exec(name);
    if (!treffer) {
      throw new Error(`Migrationsdatei ${name} passt nicht zum Muster JJJJMMTTHHMMSS_<name>.sql oder NNNN_<name>.sql`);
    }
    const version = Number(treffer[1]);
    if (nachVersion.has(version)) {
      throw new Error(`Migrationen ${nachVersion.get(version).name} und ${name} haben dieselbe Nummer ${version}`);
    }
    nachVersion.set(version, { name, version, read: () => fs.readFileSync(path.join(ordner, name), "utf8") });
  }
  return [...nachVersion.values()].sort((links, rechts) => links.version - rechts.version);
}

const ohneTransaktion = (entry) => entry.name.endsWith(OHNE_TRANSAKTION_ENDUNG);
const INDEX_ANWEISUNG = /^CREATE INDEX CONCURRENTLY IF NOT EXISTS ([a-z0-9_]+) /;
const UNGUELTIGER_INDEX_SQL = `SELECT 1 FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid
  WHERE c.relname = $1 AND c.relnamespace = ANY (current_schemas(false)::regnamespace[]) AND NOT x.indisvalid`;
const FRISTEN_LESEN_SQL = "SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('lock_timeout') AS lock_timeout, coalesce(current_setting('app.current_tenant', true), '') AS current_tenant";
const FRISTEN_SETZEN_SQL = "SELECT set_config('statement_timeout', $1, false), set_config('lock_timeout', $2, false), set_config('app.current_tenant', $3, false)";

async function ungueltigenIndexEntfernen(db, anweisung) {
  const treffer = INDEX_ANWEISUNG.exec(anweisung);
  if (!treffer) return;
  const name = treffer[1];
  const { rows } = await db.query(UNGUELTIGER_INDEX_SQL, [name]);
  if (rows.length > 0) await db.query(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
}

async function runWithoutTransaction(db, entry) {
  const zeilen = entry.read().split("\n");
  const anweisungen = zeilen.map((zeile) => zeile.trim()).filter((zeile) => zeile !== "");
  const { rows } = await db.query(FRISTEN_LESEN_SQL);
  try {
    await setCurrentTenant(db, BOOTSTRAP_TENANT_ID);
    for (const anweisung of anweisungen) {
      await ungueltigenIndexEntfernen(db, anweisung);
      await db.query(anweisung);
    }
  } finally {
    await db.query(FRISTEN_SETZEN_SQL, [rows[0].statement_timeout, rows[0].lock_timeout, rows[0].current_tenant]);
  }
}

export function schemaDdl() {
  return migrationenLesen(MIGRATIONSORDNER).map((entry) => entry.read()).join("\n");
}

const ABGELEITETE_SICHTEN = Object.freeze(["anruf_kosten_gesamt"]);

async function sichtenVorWiederholungEntfernen(db) {
  for (const sicht of ABGELEITETE_SICHTEN) await db.query(`DROP VIEW IF EXISTS ${sicht}`);
}

export async function applySchema(db) {
  await sichtenVorWiederholungEntfernen(db);
  for (const entry of migrationenLesen(MIGRATIONSORDNER)) {
    if (ohneTransaktion(entry)) await runWithoutTransaction(db, entry);
    else await db.exec(entry.read());
  }
}

function checksumOf(entry) {
  return createHash("sha256").update(entry.read()).digest("hex");
}

async function recordMigration(db, entry) {
  await db.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ($1, $2, $3)
     ON CONFLICT (version) DO NOTHING`,
    [entry.version, entry.name.replace(/\.sql$/, ""), checksumOf(entry)],
  );
}

async function versionsTableExists(db) {
  const { rows } = await db.query(
    `SELECT 1 FROM pg_class
      WHERE relname = 'schema_migrations' AND relkind = 'r'
        AND relnamespace = ANY (current_schemas(false)::regnamespace[])`,
  );
  return rows.length > 0;
}

function assertRecordedMatchFiles(rows, eintraege) {
  const nachVersion = new Map(eintraege.map((entry) => [entry.version, entry]));
  for (const row of rows) {
    const entry = nachVersion.get(Number(row.version));
    if (!entry) {
      console.log(`[migrate] Eintrag ohne Datei in schema_migrations: ${row.name}`);
      continue;
    }
    if (row.name !== entry.name.replace(/\.sql$/, "")) {
      throw new Error(`Migration ${entry.name} steht unter dem Namen ${row.name} in schema_migrations`);
    }
    if (row.checksum !== checksumOf(entry)) {
      throw new Error(`Migration ${entry.name} weicht von der eingetragenen Prüfsumme ab`);
    }
  }
}

async function execInPlatformScope(db, entry) {
  await setCurrentTenant(db, BOOTSTRAP_TENANT_ID);
  await db.exec(entry.read());
}

async function applyOneWithoutTransaction(db, entry) {
  try {
    await runWithoutTransaction(db, entry);
  } catch (err) {
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${err.message}`, { cause: err });
  }
  await recordMigration(db, entry);
}

async function applyOne(db, entry) {
  if (ohneTransaktion(entry)) return applyOneWithoutTransaction(db, entry);
  await db.query("BEGIN");
  try {
    await execInPlatformScope(db, entry);
    await recordMigration(db, entry);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${err.message}`, { cause: err });
  }
}

async function applyPendingMigrations(db, eintraege) {
  const { rows } = await db.query("SELECT version, name, checksum FROM schema_migrations");
  assertRecordedMatchFiles(rows, eintraege);
  const done = new Set(rows.map((row) => Number(row.version)));
  if (done.size === 0) await sichtenVorWiederholungEntfernen(db);
  for (const entry of eintraege) {
    if (!done.has(entry.version)) await applyOne(db, entry);
  }
}

const MIGRATIONSNAMEN_TRENNER = ", ";

async function applyFirstRun(db, entries) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('lock_timeout', $1, true)", [TAKEOVER_LOCK_TIMEOUT]);
    await sichtenVorWiederholungEntfernen(db);
    for (const entry of entries) await execInPlatformScope(db, entry);
    for (const entry of entries) await recordMigration(db, entry);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    const names = entries.map((entry) => entry.name).join(MIGRATIONSNAMEN_TRENNER);
    throw new Error(`Migration fehlgeschlagen (${names}): ${err.message}`, { cause: err });
  }
}

async function applyMigrations(db, eintraege) {
  if (!(await versionsTableExists(db))) {
    const firstOutside = eintraege.findIndex(ohneTransaktion);
    await applyFirstRun(db, firstOutside === -1 ? eintraege : eintraege.slice(0, firstOutside));
  }
  await applyPendingMigrations(db, eintraege);
}

export const KENNZAHLEN_LESER_ROLLE = "kennzahlen_leser";
const KENNZAHLEN_DATEI = "kennzahlen.sql";
const FEHLENDES_RECHT = "42501";

export async function rolleVorhanden(db, rolle) {
  const { rows } = await db.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rolle]);
  return rows.length > 0;
}

async function applyKennzahlen(db) {
  if (!(await rolleVorhanden(db, KENNZAHLEN_LESER_ROLLE))) {
    process.stderr.write("[migrate] kennzahlen übersprungen: Rolle fehlt\n");
    return;
  }
  await db.query("BEGIN");
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, KENNZAHLEN_DATEI), "utf8"));
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    if (err.code === FEHLENDES_RECHT) {
      process.stderr.write(`[migrate] kennzahlen übersprungen: ${err.message}\n`);
      return;
    }
    throw new Error(`Kennzahlen-Sicht fehlgeschlagen: ${err.message}`, { cause: err });
  }
}

function periodStartSecFromEnd(endSec) {
  return Math.floor(periodStartFromEnd(endSec).getTime() / MS_PER_SECOND);
}

async function backfillPeriodStart(db) {
  const rows = (
    await db.query(
      `SELECT id, stripe_current_period_end AS end_sec FROM tenant
        WHERE stripe_current_period_start IS NULL AND stripe_current_period_end IS NOT NULL`,
    )
  ).rows;
  for (const zeile of rows) {
    await db.query(`UPDATE tenant SET stripe_current_period_start = $1 WHERE id = $2`, [
      periodStartSecFromEnd(Number(zeile.end_sec)),
      zeile.id,
    ]);
  }
}

export async function backfillAccountEmailCase(db) {
  await db.query(`UPDATE account SET email = lower(trim(email)) WHERE email <> lower(trim(email))`);
}

async function setCurrentTenant(db, tenantId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
}

async function healNumberGeoForTenant(db, tenantId) {
  const { rows } = await db.query(`SELECT id, e164 FROM number WHERE tenant_id = $1 AND country IS NULL`, [tenantId]);
  let written = 0;
  for (const row of rows) {
    const country = countryForE164(row.e164);
    if (!country) continue;
    await db.query(`UPDATE number SET country = $1 WHERE id = $2 AND tenant_id = $3`, [country, row.id, tenantId]);
    written++;
  }
  return written;
}

async function backfillNumberGeo(db) {
  const { rows } = await db.query(`SELECT id FROM tenant`);
  let written = 0;
  for (const { id } of rows) {
    await setCurrentTenant(db, id);
    written += await healNumberGeoForTenant(db, id);
  }
  if (written) console.log(`[migrate] number geo backfill: ${written} Zeile(n) geheilt`);
}

export async function rekeyProfilesToTenant(db) {
  const inserted = (
    await db.query(
      `INSERT INTO profile (tenant_id, data)
         SELECT a.tenant_id, p.data FROM profile p JOIN account a ON a.email = p.tenant_id
         ON CONFLICT (tenant_id) DO NOTHING
       RETURNING tenant_id`,
    )
  ).rows.length;
  const deleted = (
    await db.query(
      `DELETE FROM profile
        WHERE tenant_id IN (SELECT email FROM account WHERE email IS NOT NULL)
       RETURNING tenant_id`,
    )
  ).rows.length;
  if (inserted || deleted)
    console.log(`[migrate] profile rekey email->tenant_id: +${inserted} -${deleted}`);
}

const MINUTES_PER_HOUR = 60;

const DEMO_EVENTS = [
  { id: "ev1", title: "Team-Meeting", daysAhead: 1, startHour: 10, endHour: 11 },
  { id: "ev2", title: "Mittagessen mit Alex", daysAhead: 2, startHour: 12, endHour: 13 },
  { id: "ev3", title: "Projekt-Review", daysAhead: 3, startHour: 15, endHour: 16.5 },
];

function nextWeekday(daysAhead, hour) {
  const day = jetztDatum();
  day.setDate(day.getDate() + daysAhead);
  const wholeHours = Math.floor(hour);
  const minutes = (hour % 1) * MINUTES_PER_HOUR;
  day.setHours(wholeHours, minutes, 0, 0);
  return day.toISOString();
}

export function defaultSettings() {
  return {
    agentName: "Hermes",
    greeting: DEFAULT_GREETING,
    allowCalendar: true,
    allowBooking: true,
    allowSummaries: true,
    smsSummaryOptIn: true,
    allowPersonalData: false,
    allowBankData: false,
    allowResearch: false,
    allowCallMemory: false,
    agentStyle: null,
  };
}

export function demoCalendar() {
  return DEMO_EVENTS.map((demoEvent) => ({
    id: demoEvent.id,
    title: demoEvent.title,
    start: nextWeekday(demoEvent.daysAhead, demoEvent.startHour),
    end: nextWeekday(demoEvent.daysAhead, demoEvent.endHour),
  }));
}

export async function seedDefaults(db, tenantId) {
  const neu = await db.query(
    `INSERT INTO tenant (id, status) VALUES ($1, '${TENANT_STATUS.ACTIVE}') ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId],
  );

  const s = defaultSettings();
  await db.query(
    `INSERT INTO settings
       (tenant_id, agent_name, greeting, allow_calendar, allow_booking,
        allow_summaries, allow_personal_data, allow_bank_data, sms_summary_opt_in,
        allow_research, allow_call_memory)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (tenant_id) DO NOTHING`,
    [
      tenantId,
      s.agentName,
      s.greeting,
      s.allowCalendar,
      s.allowBooking,
      s.allowSummaries,
      s.allowPersonalData,
      s.allowBankData,
      s.smsSummaryOptIn,
      s.allowResearch ?? false,
      s.allowCallMemory ?? false,
    ],
  );

  if (neu.rows.length)
    await db.query(`INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [tenantId]);

  const existing = await db.query(`SELECT 1 FROM calendar_event WHERE tenant_id = $1 LIMIT 1`, [
    tenantId,
  ]);
  if (existing.rows.length === 0) {
    for (const ev of demoCalendar()) {
      await db.query(
        `INSERT INTO calendar_event (id, tenant_id, title, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [ev.id, tenantId, ev.title, ev.start, ev.end],
      );
    }
  }
}

async function seedDefaultsInTenantScope(db, tenantId) {
  await setCurrentTenant(db, tenantId);
  await seedDefaults(db, tenantId);
}

const MIGRATION_LOCK_CLASS = 72;
const MIGRATION_LOCK_OBJECT = 1;
const MIGRATION_LOCK_KEY = [MIGRATION_LOCK_CLASS, MIGRATION_LOCK_OBJECT];
const MIGRATION_LOCK_RETRY_MS = 500;

async function tryMigrationLock(db) {
  const { rows } = await db.query("SELECT pg_try_advisory_lock($1, $2) AS got", MIGRATION_LOCK_KEY);
  return rows[0].got;
}

async function acquireMigrationLock(db) {
  if (await tryMigrationLock(db)) return;
  console.log("[migrate] Migrationssperre belegt, warte auf die andere Instanz");
  const frist = jetztMs() + POOL_GRENZEN.startStatementTimeoutMs;
  do {
    if (jetztMs() >= frist) throw new Error("Migrationssperre nach der Startfrist nicht frei geworden");
    await schlafe(MIGRATION_LOCK_RETRY_MS);
  } while (!(await tryMigrationLock(db)));
}

async function releaseMigrationLock(db) {
  await db.query("SELECT pg_advisory_unlock($1, $2)", MIGRATION_LOCK_KEY);
}

async function migrateUnderLock(db, tenantId, eintraege) {
  await applyMigrations(db, eintraege);
  await applyKennzahlen(db);
  await backfillPeriodStart(db);
  await rekeyProfilesToTenant(db);
  await backfillAccountEmailCase(db);
  await backfillNumberGeo(db);
  await seedDefaultsInTenantScope(db, tenantId);
}

export async function migrate(db, tenantId, ordner = MIGRATIONSORDNER) {
  const eintraege = migrationenLesen(ordner);
  await acquireMigrationLock(db);
  try {
    await migrateUnderLock(db, tenantId, eintraege);
  } finally {
    await releaseMigrationLock(db);
  }
}
