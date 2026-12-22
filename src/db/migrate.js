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
const AUSGANG_NAME = "0001_ausgang.sql";
const VERSIONSTABELLE_NAME = "0002_versionstabelle.sql";
const BESTAETIGUNGSCODES_NAME = "0003_bestaetigungscodes.sql";
const LOGIN_BREMSE_NAME = "0004_login_bremse.sql";
const WEBHOOK_ZUSTELLUNG_NAME = "0005_webhook_zustellung.sql";
const NOT_PLACED_MAIL_MARKER_NAME = "0006_not_placed_mail_marker.sql";
const EINSTELLUNGEN_STAND_NAME = "0007_einstellungen_stand.sql";
const PLATTFORM_KOSTENSTELLE_ZEICHEN_NAME = "0008_plattform_kostenstelle_zeichen.sql";
const MANDANT_STAND_NAME = "0009_mandant_stand.sql";
const BESTAETIGUNGSCODES_LOESCHEN_NAME = "0010_bestaetigungscodes_loeschen.sql";
const VORSPANN_BRUECKE_SPALTEN_NAME = "0011_vorspann_bruecke_spalten.sql";
const STRIPE_EREIGNIS_REGISTER_NAME = "0012_stripe_ereignis_register.sql";
const INSTANZ_LEBENSZEICHEN_NAME = "0013_instanz_lebenszeichen.sql";
const LEITUNGSPLATZ_NAME = "0014_leitungsplatz.sql";
const LEITUNGSPLATZ_RICHTUNG_NAME = "0015_leitungsplatz_richtung.sql";
const TTS_ABLAGE_NAME = "0016_tts_ablage.sql";
const KONSULT_PLATZ_NAME = "0017_konsult_platz.sql";
const BUDGET_RESERVIERUNG_NAME = "0018_budget_reservierung.sql";
const ANRUF_SCHLUESSEL_NAME = "0019_anruf_schluessel.sql";
const ANRUF_FRISTEN_NAME = "0020_anruf_fristen.sql";
const ANRUF_FRIST_GELD_NAME = "0021_anruf_frist_geld.sql";
const ANRUF_FRIST_RESERVE_NAME = "0022_anruf_frist_reserve.sql";
const ANRUFSTART_MARKER_NAME = "0023_anrufstart_marker.sql";
const ANRUF_ZAEHLER_NAME = "0024_anruf_zaehler.sql";
const ANRUF_FRIST_ABFRAGE_NAME = "0025_anruf_frist_abfrage.sql";
const ANRUF_ZUSTAND_PRUEFREGEL_NAME = "0026_anruf_zustand_pruefregel.sql";
const ANRUF_FRIST_UEBERGABE_NAME = "0027_anruf_frist_uebergabe.sql";
const PLATTFORM_ABSENDER_BINDUNG_GESCHLOSSEN_NAME = "0028_plattform_absender_bindung_geschlossen.sql";
const PROVISIONING_JOB_EINDEUTIG_NAME = "0029_provisioning_job_eindeutig.sql";
const NUMMER_SCHLUESSEL_NAME = "0030_nummer_schluessel.sql";
const PROVISIONING_JOB_INSTANZ_NAME = "0031_provisioning_job_instanz.sql";
const VORSPANN_ZUSTAND_NAME = "0032_vorspann_zustand.sql";
const VORSPANN_FRISTEN_NAME = "0033_vorspann_fristen.sql";
const NUMMER_LEBEND_NAME = "0034_nummer_lebend.sql";
const OFFENER_AUFTRAG_SCHLUESSEL_NAME = "0035_offener_auftrag_schluessel.sql";
const ANRUF_FEHLERSERIE_NAME = "0036_anruf_fehlerserie.sql";
const ANRUF_SPRACHE_AUSDRUECKLICH_NAME = "0037_anruf_sprache_ausdruecklich.sql";
const WIDERRUF_BEGINN_NAME = "0038_widerruf_beginn.sql";
const WIDERRUF_BESTAETIGUNG_NAME = "0039_widerruf_bestaetigung.sql";
const METER_VORMERKUNG_NAME = "0040_meter_vormerkung.sql";
const ANRUF_EMPFAENGERNAME_NAME = "0041_anruf_empfaengername.sql";
const TEXTE_ERZEUGT_NAME = "0042_texte_erzeugt.sql";
const BENACHRICHTIGUNG_GRUND_NAME = "0043_benachrichtigung_grund.sql";
const KUENDIGUNGSMAIL_SPRACHE_NAME = "0044_kuendigungsmail_sprache.sql";
const ZUSAMMENFASSUNG_UEBERSETZT_NAME = "0045_zusammenfassung_uebersetzt.sql";
const ANRUF_KOSTEN_NAME = "0046_anruf_kosten.sql";
const ANRUF_KI_KOSTEN_NAME = "0047_anruf_ki_kosten.sql";
const ABO_ZUSTAND_NAME = "0048_abo_zustand.sql";
const ALTE_SPRACHSPALTEN_LOESCHEN_NAME = "0049_alte_sprachspalten_loeschen.sql";
const HALT_IN_ABO_ZUSTAND_NAME = "0050_halt_in_abo_zustand.sql";
const NUMMERNKAUF_ANSPRUCH_NAME = "0051_nummernkauf_anspruch.sql";
const NUMMERNKAUF_AUFGEGEBEN_NAME = "0052_nummernkauf_aufgegeben.sql";
const NUMMERNZUSTAND_VIER_WERTE_NAME = "0053_nummernzustand_vier_werte.sql";
const ANRUF_SCHLUESSEL_SUCHE_NAME = "0054_anruf_schluessel_suche.sql";
const KUNDEN_INDIZES_NAME = "0055_kunden_indizes_ohne_transaktion.sql";
const NUMMER_SCHLUESSEL_NACHBAR_NAME = "0056_nummer_schluessel_behaelt_nachbar.sql";
const ANRUF_FRIST_NAME = "0057_anruf_frist.sql";
const TENANT_STRIPE_KUNDE_NAME = "0058_tenant_stripe_kunde_ohne_transaktion.sql";
const OHNE_TRANSAKTION_ENDUNG = "_ohne_transaktion.sql";

const TAKEOVER_LOCK_TIMEOUT = "2s";

const MIGRATION_READERS = [
  {
    name: AUSGANG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", AUSGANG_NAME), "utf8"),
  },
  {
    name: VERSIONSTABELLE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", VERSIONSTABELLE_NAME), "utf8"),
  },
  {
    name: BESTAETIGUNGSCODES_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", BESTAETIGUNGSCODES_NAME), "utf8"),
  },
  {
    name: LOGIN_BREMSE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", LOGIN_BREMSE_NAME), "utf8"),
  },
  {
    name: WEBHOOK_ZUSTELLUNG_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", WEBHOOK_ZUSTELLUNG_NAME), "utf8"),
  },
  {
    name: NOT_PLACED_MAIL_MARKER_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", NOT_PLACED_MAIL_MARKER_NAME), "utf8"),
  },
  {
    name: EINSTELLUNGEN_STAND_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", EINSTELLUNGEN_STAND_NAME), "utf8"),
  },
  {
    name: PLATTFORM_KOSTENSTELLE_ZEICHEN_NAME,
    read: () =>
      fs.readFileSync(
        path.join(__dirname, "migrations", PLATTFORM_KOSTENSTELLE_ZEICHEN_NAME),
        "utf8",
      ),
  },
  {
    name: MANDANT_STAND_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", MANDANT_STAND_NAME), "utf8"),
  },
  {
    name: BESTAETIGUNGSCODES_LOESCHEN_NAME,
    read: () =>
      fs.readFileSync(
        path.join(__dirname, "migrations", BESTAETIGUNGSCODES_LOESCHEN_NAME),
        "utf8",
      ),
  },
  {
    name: VORSPANN_BRUECKE_SPALTEN_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", VORSPANN_BRUECKE_SPALTEN_NAME), "utf8"),
  },
  {
    name: STRIPE_EREIGNIS_REGISTER_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", STRIPE_EREIGNIS_REGISTER_NAME), "utf8"),
  },
  {
    name: INSTANZ_LEBENSZEICHEN_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", INSTANZ_LEBENSZEICHEN_NAME), "utf8"),
  },
  {
    name: LEITUNGSPLATZ_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", LEITUNGSPLATZ_NAME), "utf8"),
  },
  {
    name: LEITUNGSPLATZ_RICHTUNG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", LEITUNGSPLATZ_RICHTUNG_NAME), "utf8"),
  },
  {
    name: TTS_ABLAGE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", TTS_ABLAGE_NAME), "utf8"),
  },
  {
    name: KONSULT_PLATZ_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", KONSULT_PLATZ_NAME), "utf8"),
  },
  {
    name: BUDGET_RESERVIERUNG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", BUDGET_RESERVIERUNG_NAME), "utf8"),
  },
  {
    name: ANRUF_SCHLUESSEL_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_SCHLUESSEL_NAME), "utf8"),
  },
  {
    name: ANRUF_FRISTEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRISTEN_NAME), "utf8"),
  },
  {
    name: ANRUF_FRIST_GELD_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRIST_GELD_NAME), "utf8"),
  },
  {
    name: ANRUF_FRIST_RESERVE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRIST_RESERVE_NAME), "utf8"),
  },
  {
    name: ANRUFSTART_MARKER_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUFSTART_MARKER_NAME), "utf8"),
  },
  {
    name: ANRUF_ZAEHLER_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_ZAEHLER_NAME), "utf8"),
  },
  {
    name: ANRUF_FRIST_ABFRAGE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRIST_ABFRAGE_NAME), "utf8"),
  },
  {
    name: ANRUF_ZUSTAND_PRUEFREGEL_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_ZUSTAND_PRUEFREGEL_NAME), "utf8"),
  },
  {
    name: ANRUF_FRIST_UEBERGABE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRIST_UEBERGABE_NAME), "utf8"),
  },
  {
    name: PLATTFORM_ABSENDER_BINDUNG_GESCHLOSSEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", PLATTFORM_ABSENDER_BINDUNG_GESCHLOSSEN_NAME), "utf8"),
  },
  {
    name: PROVISIONING_JOB_EINDEUTIG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", PROVISIONING_JOB_EINDEUTIG_NAME), "utf8"),
  },
  {
    name: NUMMER_SCHLUESSEL_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMER_SCHLUESSEL_NAME), "utf8"),
  },
  {
    name: PROVISIONING_JOB_INSTANZ_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", PROVISIONING_JOB_INSTANZ_NAME), "utf8"),
  },
  {
    name: VORSPANN_ZUSTAND_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", VORSPANN_ZUSTAND_NAME), "utf8"),
  },
  {
    name: VORSPANN_FRISTEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", VORSPANN_FRISTEN_NAME), "utf8"),
  },
  {
    name: NUMMER_LEBEND_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMER_LEBEND_NAME), "utf8"),
  },
  {
    name: OFFENER_AUFTRAG_SCHLUESSEL_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", OFFENER_AUFTRAG_SCHLUESSEL_NAME), "utf8"),
  },
  {
    name: ANRUF_FEHLERSERIE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FEHLERSERIE_NAME), "utf8"),
  },
  {
    name: ANRUF_SPRACHE_AUSDRUECKLICH_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_SPRACHE_AUSDRUECKLICH_NAME), "utf8"),
  },
  {
    name: WIDERRUF_BEGINN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", WIDERRUF_BEGINN_NAME), "utf8"),
  },
  {
    name: WIDERRUF_BESTAETIGUNG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", WIDERRUF_BESTAETIGUNG_NAME), "utf8"),
  },
  {
    name: METER_VORMERKUNG_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", METER_VORMERKUNG_NAME), "utf8"),
  },
  {
    name: ANRUF_EMPFAENGERNAME_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_EMPFAENGERNAME_NAME), "utf8"),
  },
  {
    name: TEXTE_ERZEUGT_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", TEXTE_ERZEUGT_NAME), "utf8"),
  },
  {
    name: BENACHRICHTIGUNG_GRUND_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", BENACHRICHTIGUNG_GRUND_NAME), "utf8"),
  },
  {
    name: KUENDIGUNGSMAIL_SPRACHE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", KUENDIGUNGSMAIL_SPRACHE_NAME), "utf8"),
  },
  {
    name: ZUSAMMENFASSUNG_UEBERSETZT_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ZUSAMMENFASSUNG_UEBERSETZT_NAME), "utf8"),
  },
  {
    name: ANRUF_KOSTEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_KOSTEN_NAME), "utf8"),
  },
  {
    name: ANRUF_KI_KOSTEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_KI_KOSTEN_NAME), "utf8"),
  },
  {
    name: ABO_ZUSTAND_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ABO_ZUSTAND_NAME), "utf8"),
  },
  {
    name: ALTE_SPRACHSPALTEN_LOESCHEN_NAME,
    read: () =>
      fs.readFileSync(path.join(__dirname, "migrations", ALTE_SPRACHSPALTEN_LOESCHEN_NAME), "utf8"),
  },
  {
    name: HALT_IN_ABO_ZUSTAND_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", HALT_IN_ABO_ZUSTAND_NAME), "utf8"),
  },
  {
    name: NUMMERNKAUF_ANSPRUCH_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMERNKAUF_ANSPRUCH_NAME), "utf8"),
  },
  {
    name: NUMMERNKAUF_AUFGEGEBEN_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMERNKAUF_AUFGEGEBEN_NAME), "utf8"),
  },
  {
    name: NUMMERNZUSTAND_VIER_WERTE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMERNZUSTAND_VIER_WERTE_NAME), "utf8"),
  },
  {
    name: ANRUF_SCHLUESSEL_SUCHE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_SCHLUESSEL_SUCHE_NAME), "utf8"),
  },
  {
    name: KUNDEN_INDIZES_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", KUNDEN_INDIZES_NAME), "utf8"),
  },
  {
    name: NUMMER_SCHLUESSEL_NACHBAR_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", NUMMER_SCHLUESSEL_NACHBAR_NAME), "utf8"),
  },
  {
    name: ANRUF_FRIST_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", ANRUF_FRIST_NAME), "utf8"),
  },
  {
    name: TENANT_STRIPE_KUNDE_NAME,
    read: () => fs.readFileSync(path.join(__dirname, "migrations", TENANT_STRIPE_KUNDE_NAME), "utf8"),
  },
];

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

function migrationTexts() {
  return MIGRATION_READERS.map((entry) => entry.read());
}

export function schemaDdl() {
  return migrationTexts().join("\n");
}

export async function applySchema(db) {
  for (const entry of MIGRATION_READERS) {
    if (ohneTransaktion(entry)) await runWithoutTransaction(db, entry);
    else await db.exec(entry.read());
  }
}

function checksumOf(entry) {
  return createHash("sha256").update(entry.read()).digest("hex");
}

async function recordMigration(db, index, entry) {
  await db.query(
    `INSERT INTO schema_migrations (version, name, checksum)
     VALUES ($1, $2, $3)
     ON CONFLICT (version) DO NOTHING`,
    [index + 1, entry.name.replace(/\.sql$/, ""), checksumOf(entry)],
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

function entryFor(version) {
  return MIGRATION_READERS[version - 1];
}

function assertRecordedMatchFiles(rows) {
  for (const row of rows) {
    const entry = entryFor(Number(row.version));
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

async function applyOneWithoutTransaction(db, index, entry) {
  try {
    await runWithoutTransaction(db, entry);
  } catch (err) {
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${err.message}`, { cause: err });
  }
  await recordMigration(db, index, entry);
}

async function applyOne(db, index, entry) {
  if (ohneTransaktion(entry)) return applyOneWithoutTransaction(db, index, entry);
  await db.query("BEGIN");
  try {
    await execInPlatformScope(db, entry);
    await recordMigration(db, index, entry);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw new Error(`Migration fehlgeschlagen (${entry.name}): ${err.message}`, { cause: err });
  }
}

async function applyPendingMigrations(db) {
  const { rows } = await db.query("SELECT version, name, checksum FROM schema_migrations");
  assertRecordedMatchFiles(rows);
  const done = new Set(rows.map((row) => Number(row.version)));
  for (const [index, entry] of MIGRATION_READERS.entries()) {
    if (!done.has(index + 1)) await applyOne(db, index, entry);
  }
}

const MIGRATIONSNAMEN_TRENNER = ", ";

async function applyFirstRun(db, entries) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('lock_timeout', $1, true)", [TAKEOVER_LOCK_TIMEOUT]);
    for (const entry of entries) await execInPlatformScope(db, entry);
    for (const [index, entry] of entries.entries()) {
      await recordMigration(db, index, entry);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    const names = entries.map((entry) => entry.name).join(MIGRATIONSNAMEN_TRENNER);
    throw new Error(`Migration fehlgeschlagen (${names}): ${err.message}`, { cause: err });
  }
}

async function applyMigrations(db) {
  if (!(await versionsTableExists(db))) {
    await applyFirstRun(db, MIGRATION_READERS.slice(0, MIGRATION_READERS.findIndex(ohneTransaktion)));
  }
  await applyPendingMigrations(db);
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
  await db.query(
    `INSERT INTO tenant (id, status) VALUES ($1, '${TENANT_STATUS.ACTIVE}') ON CONFLICT DO NOTHING`,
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

  await db.query(`INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [
    tenantId,
  ]);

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

async function migrateUnderLock(db, tenantId) {
  await applyMigrations(db);
  await applyKennzahlen(db);
  await backfillPeriodStart(db);
  await rekeyProfilesToTenant(db);
  await backfillAccountEmailCase(db);
  await backfillNumberGeo(db);
  await seedDefaultsInTenantScope(db, tenantId);
}

export async function migrate(db, tenantId) {
  await acquireMigrationLock(db);
  try {
    await migrateUnderLock(db, tenantId);
  } finally {
    await releaseMigrationLock(db);
  }
}
