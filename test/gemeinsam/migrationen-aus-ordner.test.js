import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { makePgTestStore, migrationenStarten } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ECHTER_ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const TAG_NACH_JEDER_ECHTEN_MIGRATION = "20991231";
const ZEITPUNKT_A = `${TAG_NACH_JEDER_ECHTEN_MIGRATION}120000`;
const ZEITPUNKT_B = `${TAG_NACH_JEDER_ECHTEN_MIGRATION}130000`;

const DOPPELTE_NUMMER = "9999";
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

test("K5: eine vierstellige Nummer nach einer Lücke läuft und steht mit ihrer Nummer in schema_migrations", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const nummer = (await naechsteVierstelligeNummer(db)) + 2;
  const name = `${VIERSTELLIG(nummer)}_luecke`;
  const ordner = ordnerMitEchtenMigrationen(t, { [`${name}.sql`]: "CREATE TABLE luecke_marker (id int);\n" });

  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "luecke_marker"), true, `${name}.sql wurde nicht ausgeführt`);
  const zeile = (await eingetragen(db)).find((eintrag) => eintrag.name === name);
  assert.equal(zeile?.version, String(nummer));
});

const DOPPELTE = [
  ["zwei Dateien mit demselben Zeitpunkt", `${ZEITPUNKT_A}_a.sql`, `${ZEITPUNKT_A}_b.sql`],
  ["zwei Dateien mit derselben vierstelligen Nummer", `${DOPPELTE_NUMMER}_a.sql`, `${DOPPELTE_NUMMER}_b.sql`],
];

for (const [fall, erste, zweite] of DOPPELTE) {
  test(`K6: ${fall} brechen den Start ab, die Meldung nennt beide, nichts wird ausgeführt`, async (t) => {
    const db = await datenbankAufHeutigemStand();
    const ordner = ordnerMitEchtenMigrationen(t, {
      [erste]: "CREATE TABLE doppelt_erste (id int);\n",
      [zweite]: "CREATE TABLE doppelt_zweite (id int);\n",
    });
    const vorher = await zeilenAnzahl(db);

    const fehler = await starten(db, ordner).then(
      () => null,
      (grund) => grund,
    );

    assert.ok(fehler, "der Start muss bei doppelter Zahl abbrechen");
    assert.ok(fehler.message.includes(erste), fehler.message);
    assert.ok(fehler.message.includes(zweite), fehler.message);
    assert.equal(await tabelleVorhanden(db, "doppelt_erste"), false);
    assert.equal(await tabelleVorhanden(db, "doppelt_zweite"), false);
    assert.equal(await zeilenAnzahl(db), vorher);
  });
}

const FALSCHE_NAMEN = [
  ["zu wenige Ziffern", "58_kurz.sql"],
  ["fünf Ziffern", "00058_fuenf.sql"],
  ["zwölf Ziffern", "202612221200_zwoelf.sql"],
  ["Bindestrich statt Unterstrich", "0058-bindestrich.sql"],
  ["Großbuchstabe im Namen", "0058_Gross.sql"],
  ["Endung in Großbuchstaben", "0058_x.SQL"],
  ["leerer Name", "0058_.sql"],
  ["Zeichen vor der Nummer", "x0058_vorn.sql"],
  ["doppelte Endung", "0058_x.sql.sql"],
];

for (const [fall, datei] of FALSCHE_NAMEN) {
  test(`K6: eine .sql-Datei mit falschem Namen (${fall}: ${datei}) bricht den Start ab und nennt sie, nichts wird ausgeführt`, async (t) => {
    const db = await datenbankAufHeutigemStand();
    const ordner = ordnerMitEchtenMigrationen(t, {
      [datei]: "CREATE TABLE falscher_name_marker (id int);\n",
      [`${ZEITPUNKT_A}_gut.sql`]: "CREATE TABLE guter_name_marker (id int);\n",
    });
    const vorher = await zeilenAnzahl(db);

    await assert.rejects(starten(db, ordner), (fehler) => fehler.message.includes(datei));

    assert.equal(await tabelleVorhanden(db, "falscher_name_marker"), false);
    assert.equal(await tabelleVorhanden(db, "guter_name_marker"), false, "auch eine gültige Migration darf nicht laufen");
    assert.equal(await zeilenAnzahl(db), vorher);
  });
}

test("K6: eine Datei ohne Endung .sql im Ordner wird übergangen und bricht den Start nicht ab", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    "LIESMICH.md": "Hier liegen die Migrationen.\n",
    [`${ZEITPUNKT_A}_neben_liesmich.sql`]: "CREATE TABLE neben_liesmich (id int);\n",
  });

  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "neben_liesmich"), true);
});

test("K7: ein Eintrag mit Zeitpunkt-Version ohne Datei wird nur ins Log geschrieben, der Start gelingt", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const verwaist = `${ZEITPUNKT_A}_verwaist`;
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
    ZEITPUNKT_A,
    verwaist,
    "0".repeat(64),
  ]);
  const log = t.mock.method(console, "log", () => {});

  await starten(db);

  const zeilen = log.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
  assert.ok(zeilen.some((zeile) => zeile.includes(verwaist)), zeilen.join("\n"));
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

test("K2b: eine vierstellige Nummer läuft vor einem Zeitpunkt, auch wenn ihr Name alphabetisch dahinter steht", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    "9000_basis.sql": "CREATE TABLE ordnung_basis (id int);\n",
    [`${ZEITPUNKT_A}_danach.sql`]: "ALTER TABLE ordnung_basis ADD COLUMN spaeter int;\n",
  });

  const fehler = await starten(db, ordner).then(
    () => null,
    (grund) => grund,
  );

  assert.equal(fehler, null, `der Start muss gelingen, 9000_basis.sql vor ${ZEITPUNKT_A}_danach.sql: ${fehler?.message}`);
  const { rows } = await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'ordnung_basis' AND column_name = 'spaeter'",
  );
  assert.equal(rows.length, 1, "ordnung_basis hat die Spalte spaeter nicht");
  const eingetrageneVersionen = await versionen(db);
  assert.ok(eingetrageneVersionen.includes("9000"), "version 9000 fehlt in schema_migrations");
  assert.ok(eingetrageneVersionen.includes(ZEITPUNKT_A), `version ${ZEITPUNKT_A} fehlt in schema_migrations`);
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

test("K6b: eine Datei, die nur .sql im Namen trägt (….sql.bak), wird übergangen und bricht den Start nicht ab", async (t) => {
  const db = await datenbankAufHeutigemStand();
  const ordner = ordnerMitEchtenMigrationen(t, {
    [`${ZEITPUNKT_A}_a.sql.bak`]: "CREATE TABLE sicherung_marker (id int);\n",
    [`${ZEITPUNKT_B}_gut.sql`]: "CREATE TABLE neben_sicherung (id int);\n",
  });

  await starten(db, ordner);

  assert.equal(await tabelleVorhanden(db, "neben_sicherung"), true, "die Migration neben der Sicherungskopie muss laufen");
  assert.equal(await tabelleVorhanden(db, "sicherung_marker"), false, "die Sicherungskopie darf nicht ausgeführt werden");
});
