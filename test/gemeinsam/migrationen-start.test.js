import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 90_000;
const PLATTFORM_MANDANT = "owner";
const KONTO_SUB = "konto-vor-der-versionstabelle";
const KONTO_EMAIL_GROSS = "Inhaber@Beispiel.Test";
const KONTO_EMAIL_KLEIN = "inhaber@beispiel.test";
const ERWARTETE_MIGRATIONEN = [
  { version: "1", name: "0001_ausgang" },
  { version: "2", name: "0002_versionstabelle" },
  { version: "3", name: "0003_bestaetigungscodes" },
  { version: "4", name: "0004_login_bremse" },
  { version: "5", name: "0005_webhook_zustellung" },
  { version: "6", name: "0006_not_placed_mail_marker" },
  { version: "7", name: "0007_einstellungen_stand" },
  { version: "8", name: "0008_plattform_kostenstelle_zeichen" },
  { version: "9", name: "0009_mandant_stand" },
  { version: "10", name: "0010_bestaetigungscodes_loeschen" },
  { version: "11", name: "0011_vorspann_bruecke_spalten" },
  { version: "12", name: "0012_stripe_ereignis_register" },
  { version: "13", name: "0013_instanz_lebenszeichen" },
  { version: "14", name: "0014_leitungsplatz" },
  { version: "15", name: "0015_leitungsplatz_richtung" },
  { version: "16", name: "0016_tts_ablage" },
  { version: "17", name: "0017_konsult_platz" },
  { version: "18", name: "0018_budget_reservierung" },
  { version: "19", name: "0019_anruf_schluessel" },
  { version: "20", name: "0020_anruf_fristen" },
  { version: "21", name: "0021_anruf_frist_geld" },
  { version: "22", name: "0022_anruf_frist_reserve" },
  { version: "23", name: "0023_anrufstart_marker" },
  { version: "24", name: "0024_anruf_zaehler" },
  { version: "25", name: "0025_anruf_frist_abfrage" },
  { version: "26", name: "0026_anruf_zustand_pruefregel" },
  { version: "27", name: "0027_anruf_frist_uebergabe" },
  { version: "28", name: "0028_plattform_absender_bindung_geschlossen" },
  { version: "29", name: "0029_provisioning_job_eindeutig" },
  { version: "30", name: "0030_nummer_schluessel" },
  { version: "31", name: "0031_provisioning_job_instanz" },
  { version: "32", name: "0032_vorspann_zustand" },
  { version: "33", name: "0033_vorspann_fristen" },
  { version: "34", name: "0034_nummer_lebend" },
  { version: "35", name: "0035_offener_auftrag_schluessel" },
  { version: "36", name: "0036_anruf_fehlerserie" },
  { version: "37", name: "0037_anruf_sprache_ausdruecklich" },
  { version: "38", name: "0038_widerruf_beginn" },
  { version: "39", name: "0039_widerruf_bestaetigung" },
  { version: "40", name: "0040_meter_vormerkung" },
  { version: "41", name: "0041_anruf_empfaengername" },
  { version: "42", name: "0042_texte_erzeugt" },
  { version: "43", name: "0043_benachrichtigung_grund" },
  { version: "44", name: "0044_kuendigungsmail_sprache" },
  { version: "45", name: "0045_zusammenfassung_uebersetzt" },
  { version: "46", name: "0046_anruf_kosten" },
  { version: "47", name: "0047_anruf_ki_kosten" },
  { version: "48", name: "0048_abo_zustand" },
  { version: "49", name: "0049_alte_sprachspalten_loeschen" },
  { version: "50", name: "0050_halt_in_abo_zustand" },
  { version: "51", name: "0051_nummernkauf_anspruch" },
  { version: "52", name: "0052_nummernkauf_aufgegeben" },
  { version: "53", name: "0053_nummernzustand_vier_werte" },
  { version: "54", name: "0054_anruf_schluessel_suche" },
  { version: "55", name: "0055_kunden_indizes_ohne_transaktion" },
  { version: "56", name: "0056_nummer_schluessel_behaelt_nachbar" },
  { version: "57", name: "0057_anruf_frist" },
  { version: "58", name: "0058_tenant_stripe_kunde_ohne_transaktion" },
];

async function kontenZaehlen(verbindung) {
  const { rows } = await verbindung.query("SELECT count(*)::int AS anzahl FROM account");
  return rows[0].anzahl;
}

async function startenUndHealthzLesen(adresse) {
  const prozess = await starteHermesAufEchtemPostgres(adresse, {
    HERMES_DEPLOY_TOKEN: "s1-migrationen-start-deploy-token-mindestens-32",
  });
  try {
    return (await abrufMitFrist(`${prozess.localUrl}/healthz`)).status;
  } finally {
    await prozess.stop();
  }
}

function kontoAnlegen(verbindung, email) {
  return verbindung.query("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [
    KONTO_SUB,
    email,
    PLATTFORM_MANDANT,
  ]);
}

async function imMandantenbereich(verbindung, abfrage) {
  await verbindung.query("BEGIN");
  try {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [
      PLATTFORM_MANDANT,
    ]);
    return await verbindung.query(abfrage, [PLATTFORM_MANDANT]);
  } finally {
    await verbindung.query("COMMIT");
  }
}

async function eingetragen(verbindung) {
  const { rows } = await verbindung.query(
    "SELECT version::text AS version, name FROM schema_migrations ORDER BY schema_migrations.version",
  );
  return rows;
}

async function leereDatenbankGestartet(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const healthz = await startenUndHealthzLesen(db.adresse);
  const verbindung = await db.verbinden();
  return { healthz, zeilen: await eingetragen(verbindung) };
}

async function gestarteteDatenbankMitKonto(t, email) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  await startenUndHealthzLesen(db.adresse);
  const verbindung = await db.verbinden();
  await kontoAnlegen(verbindung, email);
  return { db, verbindung };
}

test(
  "S1: leere Datenbank, Start antwortet auf /healthz mit 200 und trägt 0001_ausgang, 0002_versionstabelle und 0003_bestaetigungscodes ein",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ergebnis = await leereDatenbankGestartet(t);
    if (!ergebnis) return;
    assert.equal(ergebnis.healthz, HTTP_OK);
    assert.deepEqual(
      ergebnis.zeilen,
      ERWARTETE_MIGRATIONEN,
      "schema_migrations muss 0001_ausgang, 0002_versionstabelle und 0003_bestaetigungscodes tragen",
    );
  },
);

test(
  "S13: leere Datenbank, schema_migrations trägt je Migrationsdatei einen Namen ohne .sql",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ergebnis = await leereDatenbankGestartet(t);
    if (!ergebnis) return;
    const namen = ergebnis.zeilen.map((zeile) => zeile.name);
    assert.deepEqual(
      namen,
      [
        "0001_ausgang",
        "0002_versionstabelle",
        "0003_bestaetigungscodes",
        "0004_login_bremse",
        "0005_webhook_zustellung",
        "0006_not_placed_mail_marker",
        "0007_einstellungen_stand",
        "0008_plattform_kostenstelle_zeichen",
        "0009_mandant_stand",
        "0010_bestaetigungscodes_loeschen",
        "0011_vorspann_bruecke_spalten",
        "0012_stripe_ereignis_register",
        "0013_instanz_lebenszeichen",
        "0014_leitungsplatz",
        "0015_leitungsplatz_richtung",
        "0016_tts_ablage",
        "0017_konsult_platz",
        "0018_budget_reservierung",
        "0019_anruf_schluessel",
        "0020_anruf_fristen",
        "0021_anruf_frist_geld",
        "0022_anruf_frist_reserve",
        "0023_anrufstart_marker",
        "0024_anruf_zaehler",
        "0025_anruf_frist_abfrage",
        "0026_anruf_zustand_pruefregel",
        "0027_anruf_frist_uebergabe",
        "0028_plattform_absender_bindung_geschlossen",
        "0029_provisioning_job_eindeutig",
        "0030_nummer_schluessel",
        "0031_provisioning_job_instanz",
        "0032_vorspann_zustand",
        "0033_vorspann_fristen",
        "0034_nummer_lebend",
        "0035_offener_auftrag_schluessel",
        "0036_anruf_fehlerserie",
        "0037_anruf_sprache_ausdruecklich",
        "0038_widerruf_beginn",
        "0039_widerruf_bestaetigung",
        "0040_meter_vormerkung",
        "0041_anruf_empfaengername",
        "0042_texte_erzeugt",
        "0043_benachrichtigung_grund",
        "0044_kuendigungsmail_sprache",
        "0045_zusammenfassung_uebersetzt",
        "0046_anruf_kosten",
        "0047_anruf_ki_kosten",
        "0048_abo_zustand",
        "0049_alte_sprachspalten_loeschen",
        "0050_halt_in_abo_zustand",
        "0051_nummernkauf_anspruch",
        "0052_nummernkauf_aufgegeben",
        "0053_nummernzustand_vier_werte",
        "0054_anruf_schluessel_suche",
        "0055_kunden_indizes_ohne_transaktion",
        "0056_nummer_schluessel_behaelt_nachbar",
        "0057_anruf_frist",
        "0058_tenant_stripe_kunde_ohne_transaktion",
      ],
      "ein Name je Datei: 0001_ausgang",
    );
    assert.ok(namen.every((name) => !name.endsWith(".sql")));
  },
);

test(
  "S3: Datenbank mit Konten, aber ohne schema_migrations, wird übernommen, Konten bleiben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorbereitet = await gestarteteDatenbankMitKonto(t, KONTO_EMAIL_KLEIN);
    if (!vorbereitet) return;
    const { db, verbindung } = vorbereitet;
    await verbindung.query("DROP TABLE schema_migrations");
    const kontenVorher = await kontenZaehlen(verbindung);
    assert.equal(kontenVorher, 1);

    assert.equal(await startenUndHealthzLesen(db.adresse), HTTP_OK);

    const versionen = (await eingetragen(verbindung)).map((zeile) => zeile.version);
    assert.deepEqual(
      versionen,
      ERWARTETE_MIGRATIONEN.map(({ version }) => version),
      "jede erwartete Migration muss mit ihrer Version eingetragen sein",
    );
    assert.equal(await kontenZaehlen(verbindung), kontenVorher);
  },
);

test(
  "[NIE1] Nachzüge und Grunddaten laufen bei jedem Start weiter: Groß-E-Mail wird klein, gelöschte Einstellungen kehren zurück",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorbereitet = await gestarteteDatenbankMitKonto(t, KONTO_EMAIL_GROSS);
    if (!vorbereitet) return;
    const { db, verbindung } = vorbereitet;
    await imMandantenbereich(verbindung, "DELETE FROM settings WHERE tenant_id = $1");

    assert.equal(await startenUndHealthzLesen(db.adresse), HTTP_OK);

    const konto = await verbindung.query("SELECT email FROM account WHERE sub = $1", [KONTO_SUB]);
    assert.equal(konto.rows[0].email, KONTO_EMAIL_KLEIN);
    const einstellungen = await imMandantenbereich(
      verbindung,
      "SELECT 1 FROM settings WHERE tenant_id = $1",
    );
    assert.equal(einstellungen.rows.length, 1);
  },
);

test("S1/S13/S3: Start trägt Version 1, 2 und 3 mit Namen ohne .sql und sha256-Prüfsumme ein (ohne echtes Postgres)", async () => {
  const { db } = await makePgTestStore();
  const { rows } = await db.query(
    "SELECT version::text AS version, name, checksum FROM schema_migrations ORDER BY schema_migrations.version",
  );
  assert.deepEqual(
    rows.map(({ version, name }) => ({ version, name })),
    ERWARTETE_MIGRATIONEN,
    "schema_migrations muss 0001_ausgang, 0002_versionstabelle und 0003_bestaetigungscodes tragen",
  );
  for (const zeile of rows) assert.match(zeile.checksum, /^[0-9a-f]{64}$/);
});
