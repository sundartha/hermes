import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { migrationenLesen } from "../../src/db/migrationen-lesen.ts";
import { makePgTestStore, migrationenStarten } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ECHTER_ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const TAG_NACH_JEDER_ECHTEN_MIGRATION = "20991231";
const ZEITPUNKT_A = `${TAG_NACH_JEDER_ECHTEN_MIGRATION}120000`;
const ZEITPUNKT_B = `${TAG_NACH_JEDER_ECHTEN_MIGRATION}130000`;

const VIERSTELLIG = (nummer) => String(nummer).padStart(4, "0");
const nummerImNamen = (name) => String(Number(name.split("_")[0]));

function ordnerMitEchtenMigrationen(t, zusatz = {}) {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  fs.cpSync(ECHTER_ORDNER, ordner, { recursive: true });
  dateienHinzufuegen(ordner, zusatz);
  return ordner;
}

function dateienHinzufuegen(ordner, dateien) {
  for (const [name, inhalt] of Object.entries(dateien)) {
    const ziel = path.join(ordner, name);
    fs.mkdirSync(path.dirname(ziel), { recursive: true });
    fs.writeFileSync(ziel, inhalt);
  }
}

const starten = (db, ordner) => migrationenStarten(db, ordner);

async function leereDatenbank() {
  return neueTestdatenbank();
}

async function datenbankAufHeutigemStand() {
  const { db } = await makePgTestStore();
  return db;
}

async function eingetragen(db) {
  const { rows } = await db.query(
    "SELECT version::text AS version, name, checksum FROM schema_migrations ORDER BY schema_migrations.version",
  );
  return rows;
}

async function versionen(db) {
  return (await eingetragen(db)).map((zeile) => zeile.version);
}

async function naechsteVierstelligeNummer(db) {
  const vierstellig = (await versionen(db)).map(Number).filter((nummer) => nummer < 10_000);
  return Math.max(...vierstellig) + 1;
}

async function zeilenAnzahl(db) {
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM schema_migrations");
  return rows[0].anzahl;
}

async function tabelleVorhanden(db, tabelle) {
  const { rows } = await db.query("SELECT to_regclass($1) IS NOT NULL AS da", [tabelle]);
  return rows[0].da;
}

test("K1: eine neue Datei JJJJMMTTHHMMSS_<name>.sql läuft beim Start und steht mit der Zahl aus dem Namen in schema_migrations", async (t) => {
  const db = await leereDatenbank();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_A}_marker.sql`]: "CREATE TABLE zeitpunkt_marker (id int);\n",
  });

  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "zeitpunkt_marker"), true, "die neue Migration wurde nicht ausgeführt");
  const zeile = (await eingetragen(db)).find((eintrag) => eintrag.version === ZEITPUNKT_A);
  assert.ok(zeile, `schema_migrations hat keine Zeile mit version ${ZEITPUNKT_A}`);
  assert.equal(zeile.name, `${ZEITPUNKT_A}_marker`);
  assert.match(zeile.checksum, /^[0-9a-f]{64}$/);
});

test("K2: eine leere Datenbank wird nach der Zahl im Namen aufgebaut, erst die vierstelligen, dann die mit Zeitpunkt", async (t) => {
  const db = await leereDatenbank();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_B}_b.sql`]: "ALTER TABLE reihenfolge_marker ADD COLUMN spaeter int;\n",
    [`${ZEITPUNKT_A}_a.sql`]: "CREATE TABLE reihenfolge_marker (id int);\n",
  });

  const heutigeVersionen = await versionen(await datenbankAufHeutigemStand());

  await starten(db, ordner);

  assert.deepEqual(await versionen(db), [...heutigeVersionen, ZEITPUNKT_A, ZEITPUNKT_B]);
});

test("K3: ein zweiter Start auf heutigem Stand lässt version, name und checksum aller Zeilen unverändert", async () => {
  const db = await datenbankAufHeutigemStand();
  const vorher = await eingetragen(db);
  assert.ok(vorher.length > 0);
  for (const { version, name } of vorher) {
    assert.equal(version, nummerImNamen(name), `version von ${name} muss die Zahl am Anfang des Dateinamens sein`);
  }

  await starten(db);

  assert.deepEqual(await eingetragen(db), vorher);
});

test("K4: eine Migration mit früherem Zeitpunkt, die nach einer späteren dazukommt, wird nachgeholt, die spätere läuft nicht noch einmal", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_B}_b.sql`]: "CREATE TABLE spaete_marker (id int);\nINSERT INTO spaete_marker VALUES (1);\n",
  });
  await starten(db, ordner);

  dateienHinzufuegen(ordner, { [`${ZEITPUNKT_A}_a.sql`]: "CREATE TABLE fruehe_marker (id int);\n" });
  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "fruehe_marker"), true, "die nachgereichte Migration wurde nicht ausgeführt");
  assert.ok((await versionen(db)).includes(ZEITPUNKT_A), `version ${ZEITPUNKT_A} fehlt in schema_migrations`);
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM spaete_marker");
  assert.equal(rows[0].anzahl, 1, "die spätere Migration darf nicht noch einmal laufen");
});

test("K4: eine vierstellige Nummer, die nach einer Migration mit Zeitpunkt dazukommt, wird nachgeholt", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_A}_a.sql`]: "CREATE TABLE zeitpunkt_zuerst (id int);\nINSERT INTO zeitpunkt_zuerst VALUES (1);\n",
  });
  await starten(db, ordner);

  const nummer = await naechsteVierstelligeNummer(db);
  const nachzuegler = `${VIERSTELLIG(nummer)}_x`;
  dateienHinzufuegen(ordner, { [`${nachzuegler}.sql`]: "CREATE TABLE vierstellig_danach (id int);\n" });
  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "vierstellig_danach"), true, `${nachzuegler}.sql wurde nicht ausgeführt`);
  const zeile = (await eingetragen(db)).find((eintrag) => eintrag.name === nachzuegler);
  assert.equal(zeile?.version, String(nummer));
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM zeitpunkt_zuerst");
  assert.equal(rows[0].anzahl, 1, "die Migration mit Zeitpunkt darf nicht noch einmal laufen");
});

test("Jede Migration schreibt im Bereich des Betreibers, auch wenn die vorige den Bereich auf einen Kunden gestellt hat", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_A}_a.sql`]: "SELECT set_config('app.current_tenant', 'k-fremd', false);\n",
    [`${ZEITPUNKT_B}_b.sql`]: "CREATE TABLE bereich_marker AS SELECT current_setting('app.current_tenant', true) AS bereich;\n",
  });

  await starten(db, ordner);

  assert.deepEqual((await db.query("SELECT bereich FROM bereich_marker")).rows, [{ bereich: "owner" }]);
});

const ordnerNurMit = (t, namen) => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  for (const name of namen) fs.writeFileSync(path.join(ordner, name), "SELECT 1;\n");
  return ordner;
};

for (const { fall, dateien, reihenfolge } of [
  { fall: "eine vierstellige Nummer läuft vor einem Zeitpunkt, auch wenn ihr Name alphabetisch dahinter steht", dateien: ["20991231120000_danach.sql", "9000_basis.sql"], reihenfolge: ["9000_basis.sql", "20991231120000_danach.sql"] },
  { fall: "eine Datei ohne Endung .sql wird übergangen", dateien: ["0001_a.sql", "LIESMICH.md"], reihenfolge: ["0001_a.sql"] },
  { fall: "eine Sicherungskopie .sql.bak wird übergangen", dateien: ["0001_a.sql", "0002_b.sql.bak"], reihenfolge: ["0001_a.sql"] },
]) {
  test(`Migrationsordner: ${fall}`, (t) => {
    assert.deepEqual(migrationenLesen(ordnerNurMit(t, dateien)).map(({ name }) => name), reihenfolge);
  });
}

for (const [fall, erste, zweite] of [
  ["demselben Zeitpunkt", "20991231120000_a.sql", "20991231120000_b.sql"],
  ["derselben vierstelligen Nummer", "9999_a.sql", "9999_b.sql"],
]) {
  test(`Migrationsordner: zwei Dateien mit ${fall} sind ein Fehler, der beide nennt`, (t) => {
    const ordner = ordnerNurMit(t, [erste, zweite]);
    assert.throws(() => migrationenLesen(ordner), ({ message }) => message.includes(erste) && message.includes(zweite));
  });
}

for (const [fall, datei] of [
  ["zu wenige Ziffern", "58_kurz.sql"],
  ["fünf Ziffern", "00058_fuenf.sql"],
  ["zwölf Ziffern", "202612221200_zwoelf.sql"],
  ["Bindestrich statt Unterstrich", "0058-bindestrich.sql"],
  ["Großbuchstabe im Namen", "0058_Gross.sql"],
  ["Endung in Großbuchstaben", "0058_x.SQL"],
  ["leerer Name", "0058_.sql"],
  ["Zeichen vor der Nummer", "x0058_vorn.sql"],
  ["doppelte Endung", "0058_x.sql.sql"],
]) {
  test(`Migrationsordner: ein falscher Name (${fall}: ${datei}) ist ein Fehler, der die Datei nennt`, (t) => {
    const ordner = ordnerNurMit(t, ["0001_a.sql", datei]);
    assert.throws(() => migrationenLesen(ordner), ({ message }) => message.includes(datei));
  });
}

test("K6: zwei Dateien mit demselben Zeitpunkt brechen den Start ab, die Meldung nennt beide, nichts wird ausgeführt", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const erste = `${ZEITPUNKT_A}_a.sql`;
  const zweite = `${ZEITPUNKT_A}_b.sql`;
  const ordner = ordnerMitEchtenMigrationen(t, {
    [erste]: "CREATE TABLE doppelt_erste (id int);\n",
    [zweite]: "CREATE TABLE doppelt_zweite (id int);\n",
  });
  const vorher = await zeilenAnzahl(db);

  await assert.rejects(starten(db, ordner), ({ message }) => message.includes(erste) && message.includes(zweite));

  assert.equal(await tabelleVorhanden(db, "doppelt_erste"), false);
  assert.equal(await tabelleVorhanden(db, "doppelt_zweite"), false);
  assert.equal(await zeilenAnzahl(db), vorher);
});

test("K8: eine Migration in einem Unterordner läuft nicht und bricht den Start nicht ab", async (t) => {
  const db = await leereDatenbank();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`rueckbau/${ZEITPUNKT_A}_drop.sql`]: "CREATE TABLE rueckbau_marker (id int);\n",
    [`${ZEITPUNKT_B}_oben.sql`]: "CREATE TABLE oben_marker (id int);\n",
  });

  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "oben_marker"), true, "die Migration direkt im Ordner muss laufen");
  assert.equal(await tabelleVorhanden(db, "rueckbau_marker"), false);
  assert.ok(!(await versionen(db)).includes(ZEITPUNKT_A), "die Migration aus dem Unterordner darf nicht eingetragen sein");
});

test("K9: ohne Datei ohne Transaktion baut die Übernahme alle Dateien in einer Transaktion; scheitert eine, bleibt nichts zurück", async (t) => {
  const db = await leereDatenbank();
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  const kopiert = ["0001_ausgang.sql", "0002_versionstabelle.sql"];
  for (const name of kopiert) fs.copyFileSync(path.join(ECHTER_ORDNER, name), path.join(ordner, name));
  const kaputt = `${ZEITPUNKT_A}_kaputt.sql`;
  dateienHinzufuegen(ordner, { [kaputt]: "SELECT 1/0;\n" });

  const fehler = await starten(db, ordner).then(
    () => null,
    (grund) => grund,
  );

  assert.ok(fehler, "der Start muss abbrechen, wenn eine Migration scheitert");
  for (const name of [...kopiert, kaputt]) {
    assert.ok(fehler.message.includes(name), `die Meldung nennt ${name} nicht: ${fehler.message}`);
  }
  assert.equal(await tabelleVorhanden(db, "schema_migrations"), false, "schema_migrations ist nach dem Abbruch zurückgeblieben");
  assert.equal(await tabelleVorhanden(db, "account"), false, "account ist nach dem Abbruch zurückgeblieben");
});
