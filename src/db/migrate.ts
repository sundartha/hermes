import { createHash } from "node:crypto";
import { z } from "zod";
import {
  BOOTSTRAP_TENANT_ID,
  KYC_LEVEL,
  TENANT_STATUS,
  countryForE164,
  periodStartFromEnd,
  type Kundeneinstellungen,
} from "../begriffe/eingang.ts";
import { DEFAULT_GREETING } from "../i18n/eingang.ts";
import { MS_PER_SECOND, POOL_GRENZEN, fehlerText, jetztDatum, jetztMs, schlafe } from "../utils/eingang.ts";
import type { Skriptverbindung, Verbindung } from "./arbeitsschritt.ts";
import { imMandantenArbeit } from "./im-mandanten-arbeit.ts";
import { MIGRATIONSORDNER, migrationenLesen, type Migration } from "./migrationen-lesen.ts";

interface Standardeinstellungen extends Kundeneinstellungen, Record<string, unknown> {}

interface Demotermin {
  id: string;
  title: string;
  start: string;
  end: string;
}

const OHNE_TRANSAKTION_ENDUNG = "_ohne_transaktion.sql";

const TAKEOVER_LOCK_TIMEOUT = "2s";

const ohneTransaktion = (entry: Migration): boolean => entry.name.endsWith(OHNE_TRANSAKTION_ENDUNG);
const INDEX_ANWEISUNG = /^CREATE INDEX CONCURRENTLY IF NOT EXISTS ([a-z0-9_]+) /;
const UNGUELTIGER_INDEX_SQL = `SELECT 1 FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid
  WHERE c.relname = $1 AND c.relnamespace = ANY (current_schemas(false)::regnamespace[]) AND NOT x.indisvalid`;
const FRISTEN_LESEN_SQL = "SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('lock_timeout') AS lock_timeout";
const FRISTEN_SETZEN_SQL = "SELECT set_config('statement_timeout', $1, false), set_config('lock_timeout', $2, false)";

const FRISTEN = z.object({ rows: z.tuple([z.object({ statement_timeout: z.string(), lock_timeout: z.string() })]) });
const EINGETRAGENE = z.array(z.object({ version: z.coerce.number(), name: z.string(), checksum: z.string() }));
const KUNDEN_OHNE_BEGINN = z.array(z.object({ id: z.string(), end_sec: z.coerce.number() }));
const NUMMERN_OHNE_LAND = z.array(z.object({ id: z.string(), tenant_id: z.string(), e164: z.string().nullable() }));
const MIGRATIONSSPERRE = z.object({ rows: z.tuple([z.object({ got: z.boolean() })]) });

async function ungueltigenIndexEntfernen(db: Verbindung, anweisung: string): Promise<void> {
  const name = INDEX_ANWEISUNG.exec(anweisung)?.[1];
  if (!name) return;
  const { rows } = await db.query(UNGUELTIGER_INDEX_SQL, [name]);
  if (rows.length > 0) await db.query(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
}

async function runWithoutTransaction(db: Verbindung, entry: Migration): Promise<void> {
  const zeilen = entry.read().split("\n");
  const anweisungen = zeilen.map((zeile) => zeile.trim()).filter((zeile) => zeile !== "");
  const [fristen] = FRISTEN.parse(await db.query(FRISTEN_LESEN_SQL)).rows;
  try {
    for (const anweisung of anweisungen) {
      await ungueltigenIndexEntfernen(db, anweisung);
      await db.query(anweisung);
    }
  } finally {
    await db.query(FRISTEN_SETZEN_SQL, [fristen.statement_timeout, fristen.lock_timeout]);
  }
}

export function schemaDdl(): string {
  return migrationenLesen(MIGRATIONSORDNER).map((entry) => entry.read()).join("\n");
}

const ABGELEITETE_SICHTEN = Object.freeze(["anruf_kosten_gesamt"]);
const GELOESCHTE_SPALTE_BEREITSTELLEN_SQL =
  "ALTER TABLE IF EXISTS zusammenfassung_uebersetzt ADD COLUMN IF NOT EXISTS text TEXT NOT NULL DEFAULT ''";

async function wiederholungVorbereiten(db: Verbindung): Promise<void> {
  for (const sicht of ABGELEITETE_SICHTEN) await db.query(`DROP VIEW IF EXISTS ${sicht}`);
  await db.query(GELOESCHTE_SPALTE_BEREITSTELLEN_SQL);
}

export async function applySchema(db: Skriptverbindung): Promise<void> {
  await wiederholungVorbereiten(db);
  for (const entry of migrationenLesen(MIGRATIONSORDNER)) {
    if (ohneTransaktion(entry)) await runWithoutTransaction(db, entry);
    else await db.exec(entry.read());
  }
}

function checksumOf(entry: Migration): string {
  return createHash("sha256").update(entry.read()).digest("hex");
}

async function recordMigration(db: Verbindung, entry: Migration): Promise<void> {
  await db.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ($1, $2, $3)
     ON CONFLICT (version) DO NOTHING`,
    [entry.version, entry.name.replace(/\.sql$/, ""), checksumOf(entry)],
  );
}

async function versionsTableExists(db: Verbindung): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM pg_class
      WHERE relname = 'schema_migrations' AND relkind = 'r'
        AND relnamespace = ANY (current_schemas(false)::regnamespace[])`,
  );
  return rows.length > 0;
}

function assertRecordedMatchFiles(rows: z.infer<typeof EINGETRAGENE>, eintraege: Migration[]): void {
  const nachVersion = new Map(eintraege.map((entry) => [entry.version, entry]));
  for (const row of rows) {
    const entry = nachVersion.get(row.version);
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

async function execInPlatformScope(db: Skriptverbindung, entry: Migration): Promise<void> {
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [BOOTSTRAP_TENANT_ID]);
  await db.exec(entry.read());
}

async function applyOneWithoutTransaction(db: Verbindung, entry: Migration): Promise<void> {
  try {
    await runWithoutTransaction(db, entry);
  } catch (err) {
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${fehlerText(err)}`, { cause: err });
  }
  await recordMigration(db, entry);
}

async function applyOne(db: Skriptverbindung, entry: Migration): Promise<void> {
  if (ohneTransaktion(entry)) return applyOneWithoutTransaction(db, entry);
  await db.query("BEGIN");
  try {
    await execInPlatformScope(db, entry);
    await recordMigration(db, entry);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${fehlerText(err)}`, { cause: err });
  }
}

async function applyPendingMigrations(db: Skriptverbindung, eintraege: Migration[]): Promise<void> {
  const { rows } = await db.query("SELECT version, name, checksum FROM schema_migrations");
  const eingetragene = EINGETRAGENE.parse(rows);
  assertRecordedMatchFiles(eingetragene, eintraege);
  const done = new Set(eingetragene.map((row) => row.version));
  if (done.size === 0) await wiederholungVorbereiten(db);
  for (const entry of eintraege) {
    if (!done.has(entry.version)) await applyOne(db, entry);
  }
}

const MIGRATIONSNAMEN_TRENNER = ", ";

async function applyFirstRun(db: Skriptverbindung, entries: Migration[]): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('lock_timeout', $1, true)", [TAKEOVER_LOCK_TIMEOUT]);
    await wiederholungVorbereiten(db);
    for (const entry of entries) await execInPlatformScope(db, entry);
    for (const entry of entries) await recordMigration(db, entry);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    const names = entries.map((entry) => entry.name).join(MIGRATIONSNAMEN_TRENNER);
    throw new Error(`Migration fehlgeschlagen (${names}): ${fehlerText(err)}`, { cause: err });
  }
}

async function applyMigrations(db: Skriptverbindung, eintraege: Migration[]): Promise<void> {
  if (!(await versionsTableExists(db))) {
    const firstOutside = eintraege.findIndex(ohneTransaktion);
    await applyFirstRun(db, firstOutside === -1 ? eintraege : eintraege.slice(0, firstOutside));
  }
  await applyPendingMigrations(db, eintraege);
}

function periodStartSecFromEnd(endSec: number): number {
  return Math.floor(periodStartFromEnd(endSec).getTime() / MS_PER_SECOND);
}

async function backfillPeriodStart(db: Verbindung): Promise<void> {
  const { rows } = await db.query(
    `SELECT id, stripe_current_period_end AS end_sec FROM tenant
        WHERE stripe_current_period_start IS NULL AND stripe_current_period_end IS NOT NULL`,
  );
  for (const zeile of KUNDEN_OHNE_BEGINN.parse(rows)) {
    await db.query(`UPDATE tenant SET stripe_current_period_start = $1 WHERE id = $2`, [
      periodStartSecFromEnd(zeile.end_sec),
      zeile.id,
    ]);
  }
}

export async function backfillAccountEmailCase(db: Verbindung): Promise<void> {
  await db.query(`UPDATE account SET email = lower(trim(email)) WHERE email <> lower(trim(email))`);
}

async function backfillNumberGeo(db: Verbindung): Promise<void> {
  const { rows } = await db.query(`SELECT id, tenant_id, e164 FROM nummern_aller_mandanten() WHERE country IS NULL`);
  let written = 0;
  for (const row of NUMMERN_OHNE_LAND.parse(rows)) {
    const country = countryForE164(row.e164);
    if (!country) continue;
    await imMandantenArbeit(db, { tenantId: row.tenant_id }, () =>
      db.query(`UPDATE number SET country = $1 WHERE id = $2 AND tenant_id = $3`, [country, row.id, row.tenant_id]),
    );
    written++;
  }
  if (written) console.log(`[migrate] number geo backfill: ${String(written)} Zeile(n) geheilt`);
}

const MINUTES_PER_HOUR = 60;

const DEMO_EVENTS = [
  { id: "ev1", title: "Team-Meeting", daysAhead: 1, startHour: 10, endHour: 11 },
  { id: "ev2", title: "Mittagessen mit Alex", daysAhead: 2, startHour: 12, endHour: 13 },
  { id: "ev3", title: "Projekt-Review", daysAhead: 3, startHour: 15, endHour: 16.5 },
];

function nextWeekday(daysAhead: number, hour: number): string {
  const day = jetztDatum();
  day.setDate(day.getDate() + daysAhead);
  const wholeHours = Math.floor(hour);
  const minutes = (hour % 1) * MINUTES_PER_HOUR;
  day.setHours(wholeHours, minutes, 0, 0);
  return day.toISOString();
}

export function defaultSettings(): Standardeinstellungen {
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

export function demoCalendar(): Demotermin[] {
  return DEMO_EVENTS.map((demoEvent) => ({
    id: demoEvent.id,
    title: demoEvent.title,
    start: nextWeekday(demoEvent.daysAhead, demoEvent.startHour),
    end: nextWeekday(demoEvent.daysAhead, demoEvent.endHour),
  }));
}

export async function seedDefaults(db: Verbindung, tenantId: string): Promise<void> {
  const neu = await db.query(
    `INSERT INTO tenant (id, status) VALUES ($1, '${TENANT_STATUS.ACTIVE}') ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId],
  );

  const einstellungen = defaultSettings();
  await db.query(
    `INSERT INTO settings
       (tenant_id, agent_name, greeting, allow_calendar, allow_booking,
        allow_summaries, allow_personal_data, allow_bank_data, sms_summary_opt_in,
        allow_research, allow_call_memory)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (tenant_id) DO NOTHING`,
    [
      tenantId,
      einstellungen.agentName,
      einstellungen.greeting,
      einstellungen.allowCalendar,
      einstellungen.allowBooking,
      einstellungen.allowSummaries,
      einstellungen.allowPersonalData,
      einstellungen.allowBankData,
      einstellungen.smsSummaryOptIn,
      einstellungen.allowResearch,
      einstellungen.allowCallMemory,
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

export async function betreiberEintragen(client: Verbindung, anmeldung: string): Promise<void> {
  const eigeneAnmeldung = anmeldung.trim();
  if (eigeneAnmeldung) {
    await client.query(`UPDATE tenant SET idp_subject = $2 WHERE id = $1 AND COALESCE(idp_subject, '') = ''`, [
      BOOTSTRAP_TENANT_ID,
      eigeneAnmeldung,
    ]);
  }
  await client.query(`UPDATE tenant SET kyc_level = $2 WHERE id = $1 AND kyc_level IS NULL`, [
    BOOTSTRAP_TENANT_ID,
    KYC_LEVEL.ID_VERIFIED,
  ]);
}

async function seedDefaultsInTenantScope(db: Verbindung, tenantId: string): Promise<void> {
  await imMandantenArbeit(db, { tenantId }, () => seedDefaults(db, tenantId));
}

const MIGRATION_LOCK_CLASS = 72;
const MIGRATION_LOCK_OBJECT = 1;
const MIGRATION_LOCK_KEY = [MIGRATION_LOCK_CLASS, MIGRATION_LOCK_OBJECT];
const MIGRATION_LOCK_RETRY_MS = 500;

async function tryMigrationLock(db: Verbindung): Promise<boolean> {
  const [sperre] = MIGRATIONSSPERRE.parse(await db.query("SELECT pg_try_advisory_lock($1, $2) AS got", MIGRATION_LOCK_KEY)).rows;
  return sperre.got;
}

async function acquireMigrationLock(db: Verbindung): Promise<void> {
  if (await tryMigrationLock(db)) return;
  console.log("[migrate] Migrationssperre belegt, warte auf die andere Instanz");
  const frist = jetztMs() + POOL_GRENZEN.startStatementTimeoutMs;
  do {
    if (jetztMs() >= frist) throw new Error("Migrationssperre nach der Startfrist nicht frei geworden");
    await schlafe(MIGRATION_LOCK_RETRY_MS);
  } while (!(await tryMigrationLock(db)));
}

async function releaseMigrationLock(db: Verbindung): Promise<void> {
  await db.query("SELECT pg_advisory_unlock($1, $2)", MIGRATION_LOCK_KEY);
}

async function migrateUnderLock(db: Skriptverbindung, tenantId: string, eintraege: Migration[]): Promise<void> {
  await applyMigrations(db, eintraege);
  await backfillPeriodStart(db);
  await backfillAccountEmailCase(db);
  await backfillNumberGeo(db);
  await seedDefaultsInTenantScope(db, tenantId);
}

export async function migrate(db: Skriptverbindung, tenantId: string, ordner: string = MIGRATIONSORDNER): Promise<void> {
  const eintraege = migrationenLesen(ordner);
  await acquireMigrationLock(db);
  try {
    await migrateUnderLock(db, tenantId, eintraege);
  } finally {
    await releaseMigrationLock(db);
  }
}
