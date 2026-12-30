import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 90_000;
const PLATTFORM_MANDANT = "owner";
const KONTO_SUB = "konto-vor-der-versionstabelle";
const KONTO_EMAIL_GROSS = "Inhaber@Beispiel.Test";
const KONTO_EMAIL_KLEIN = "inhaber@beispiel.test";
const ERSTE_DREI = ["0001_ausgang", "0002_versionstabelle", "0003_bestaetigungscodes"];
const nummerImNamen = (name) => String(Number(name.split("_")[0]));

async function eingetragenAufTestdatenbank() {
  const { db } = await makePgTestStore();
  const { rows } = await db.query(
    "SELECT version::text AS version, name, checksum FROM schema_migrations ORDER BY schema_migrations.version",
  );
  return rows;
}

async function erwarteteMigrationen() {
  return (await eingetragenAufTestdatenbank()).map(({ version, name }) => ({ version, name }));
}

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
      await erwarteteMigrationen(),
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
      (await erwarteteMigrationen()).map(({ name }) => name),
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
      (await erwarteteMigrationen()).map(({ version }) => version),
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

test("S1/S13/S3: Start trägt je Migrationsdatei die Zahl aus dem Namen als Version, den Namen ohne .sql und eine sha256-Prüfsumme ein (ohne echtes Postgres)", async () => {
  const zeilen = await eingetragenAufTestdatenbank();
  assert.deepEqual(
    zeilen.slice(0, ERSTE_DREI.length).map(({ name }) => name),
    ERSTE_DREI,
    "schema_migrations muss mit 0001_ausgang, 0002_versionstabelle und 0003_bestaetigungscodes beginnen",
  );
  for (const zeile of zeilen) {
    assert.equal(zeile.version, nummerImNamen(zeile.name), `version von ${zeile.name}`);
    assert.ok(!zeile.name.endsWith(".sql"), zeile.name);
    assert.match(zeile.checksum, /^[0-9a-f]{64}$/);
  }
});
