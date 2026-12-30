import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { makePgStore } from "../../src/store/pg.js";
import { makePgTestStore } from "../pg-helpers.js";
import { aufraeumenVormerken, neueTestdatenbank, vorlage } from "../testdatenbank.js";
import { skriptLauf } from "./skript-lauf.js";

const ZEITGRENZE_MS = 120_000;
const KIND = fileURLToPath(new URL("../testdatenbank-kind.js", import.meta.url));
const FRISCH_VARIABLE = "TESTVORLAGEN_FRISCH";

const TABELLE_ZAEHLEN =
  "SELECT count(*)::int AS anzahl FROM pg_tables WHERE tablename = 'isolationsprobe'";

async function anzahl(db, sql) {
  const { rows } = await db.query(sql);
  return rows[0].anzahl;
}

test("Isolation A: Speicher hinterlaesst Zeile und Tabelle", async () => {
  const { db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id) VALUES ('isolationsprobe')");
  await db.exec("CREATE TABLE isolationsprobe (wert int)");
  assert.equal(await anzahl(db, TABELLE_ZAEHLEN), 1);
});

test("Isolation B: neuer Speicher sieht weder Zeile noch Tabelle", async () => {
  const { db } = await makePgTestStore();
  const zeilen = "SELECT count(*)::int AS anzahl FROM tenant WHERE id = 'isolationsprobe'";
  assert.equal(await anzahl(db, zeilen), 0);
  assert.equal(await anzahl(db, TABELLE_ZAEHLEN), 0);
});

test("Isolation C: direkte Datenbank legt Tabelle an", async () => {
  const db = await neueTestdatenbank();
  await db.exec("CREATE TABLE isolationsprobe (wert int)");
  assert.equal(await anzahl(db, TABELLE_ZAEHLEN), 1);
});

test("Isolation D: neue direkte Datenbank sieht die Tabelle nicht", async () => {
  const db = await neueTestdatenbank();
  assert.equal(await anzahl(db, TABELLE_ZAEHLEN), 0);
});

async function mitFrischVariable(wert, lauf) {
  const alt = process.env[FRISCH_VARIABLE];
  const setzen = (neu) => {
    if (neu === undefined) delete process.env[FRISCH_VARIABLE];
    else process.env[FRISCH_VARIABLE] = neu;
  };
  setzen(wert);
  try {
    await lauf();
  } finally {
    setzen(alt);
  }
}

function tabelleAnlegen(tabelle) {
  return (db) => db.exec(`CREATE TABLE ${tabelle} (wert int)`);
}

async function tabellen(abbild) {
  const db = await aufraeumenVormerken()(abbild);
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  return rows.map(({ tablename }) => tablename);
}

test("Vorlagen: eine mit TESTVORLAGEN_FRISCH gebaute Vorlage landet nicht im gemeinsamen Vorrat", async () => {
  const name = `probe-frisch-${process.pid}`;
  await mitFrischVariable("1", () => vorlage(name, tabelleAnlegen("frisch_gebaut"), ["eins"]));
  await mitFrischVariable(undefined, async () => {
    const abbild = await vorlage(name, tabelleAnlegen("spaeter_gebaut"), ["eins"]);
    assert.deepEqual(await tabellen(abbild), ["spaeter_gebaut"]);
  });
});

test("Vorlagen: mit TESTVORLAGEN_FRISCH baut die Vorlage neu, statt sie aus dem gemeinsamen Vorrat zu laden", async () => {
  const name = `probe-kette-${process.pid}`;
  await mitFrischVariable(undefined, () => vorlage(name, tabelleAnlegen("aus_dem_vorrat"), ["eins"]));
  await mitFrischVariable("1", async () => {
    const abbild = await vorlage(name, tabelleAnlegen("frisch_gebaut"), ["eins"]);
    assert.deepEqual(await tabellen(abbild), ["frisch_gebaut"]);
  });
});

test("Vorlagen: ohne TESTVORLAGEN_FRISCH kommt die Vorlage beim zweiten Mal aus dem gemeinsamen Vorrat", async () => {
  const name = `probe-vorrat-${process.pid}`;
  await mitFrischVariable(undefined, async () => {
    await vorlage(name, tabelleAnlegen("aus_dem_vorrat"), ["eins"]);
    const abbild = await vorlage(name, tabelleAnlegen("neu_gebaut"), ["eins"]);
    assert.deepEqual(await tabellen(abbild), ["aus_dem_vorrat"]);
  });
});

for (const { sql, erwartet } of [
  { sql: "5::int8", erwartet: 5 },
  { sql: "9007199254740993::int8", erwartet: 9007199254740993n },
  { sql: "1.50::numeric", erwartet: "1.50" },
  { sql: "true", erwartet: true },
  { sql: String.raw`'\x0102'::bytea`, erwartet: new Uint8Array([1, 2]) },
  { sql: "'2026-01-02T03:04:05Z'::timestamptz", erwartet: new Date("2026-01-02T03:04:05.000Z") },
  { sql: "'2026-01-02'::date", erwartet: new Date("2026-01-02T00:00:00.000Z") },
  { sql: `'{"a":1}'::jsonb`, erwartet: { a: 1 } },
  { sql: "ARRAY[1,NULL,3]::int4[]", erwartet: [1, null, 3] },
  { sql: "'1 day'::interval", erwartet: "1 day" },
]) {
  test(`Werte: ${sql} kommt aus der Testdatenbank als ${typeof erwartet === "object" ? erwartet.constructor.name : typeof erwartet}`, async () => {
    const db = await neueTestdatenbank();
    const { rows } = await db.query(`SELECT ${sql} AS wert`);
    assert.deepEqual(rows, [{ wert: erwartet }]);
  });
}

test("Uhr: verstellt ein Test Date, liefert now() in der Testdatenbank die verstellte Zeit", async (t) => {
  const db = await neueTestdatenbank();
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2031-05-06T07:08:09.000Z") });
  const { rows } = await db.query("SELECT now() AS zeit");
  assert.deepEqual(rows, [{ zeit: new Date("2031-05-06T07:08:09.000Z") }]);
});

async function kindAusfuehren(fall) {
  const { status, ausgabe } = await skriptLauf(`testdatenbank-kind.js ${fall}`, [process.execPath, KIND, fall]);
  assert.equal(status, 0, `Kind ${fall} endete rot:\n${ausgabe}`);
}

test("Aufraeumen (a): laufender Speichervorgang", { timeout: ZEITGRENZE_MS }, () => kindAusfuehren("a"));
test("Aufraeumen (b): laufende Abfrage ohne Speicher", { timeout: ZEITGRENZE_MS }, () => kindAusfuehren("b"));
test("Aufraeumen (c): verlorener Haken", { timeout: ZEITGRENZE_MS }, () => kindAusfuehren("c"));

const KATALOG_ABFRAGEN_SCHEMA_PUBLIC = {
  spalten: `SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`,
  constraints: `SELECT conrelid::regclass::text AS tabelle, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`,
  indexe:
    "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2",
  policies: "SELECT * FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname",
  trigger: `SELECT tgrelid::regclass::text AS tabelle, tgname, pg_get_triggerdef(oid) AS def
    FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`,
  funktionen: `SELECT proname, pg_get_function_identity_arguments(oid) AS argumente,
    pg_get_functiondef(oid) AS def, proacl::text AS rechte
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1, 2`,
  zeilensicherheit: `SELECT relname, relkind, relrowsecurity, relforcerowsecurity, relacl::text AS rechte
    FROM pg_class WHERE relnamespace = 'public'::regnamespace ORDER BY 1`,
  rechte: `SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
    WHERE table_schema = 'public' ORDER BY 1, 2, 3`,
  spaltenrechte: `SELECT attrelid::regclass::text AS tabelle, attname, attacl::text AS rechte
    FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid
    WHERE relnamespace = 'public'::regnamespace AND attacl IS NOT NULL ORDER BY 1, 2`,
  sequenzen: "SELECT * FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename",
};

async function tabellenDaten(db) {
  const { rows: tabellen } = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
  );
  const daten = {};
  for (const { tablename } of tabellen) {
    const { rows } = await db.query(`SELECT * FROM public."${tablename}"`);
    const ohneAnlagezeit = rows.map((zeile) => {
      const kopie = { ...zeile };
      if (tablename === "tenant") delete kopie.created_at;
      return JSON.stringify(kopie);
    });
    daten[tablename] = ohneAnlagezeit.sort();
  }
  return daten;
}

async function beschreibung(db) {
  const katalog = {};
  for (const [bereich, sql] of Object.entries(KATALOG_ABFRAGEN_SCHEMA_PUBLIC))
    katalog[bereich] = (await db.query(sql)).rows;
  return { katalog, daten: await tabellenDaten(db) };
}

test("Gleichheit: Schema-Vorlage plus init gleicht frischer Datenbank plus init", async () => {
  const frisch = await neueTestdatenbank();
  const frischerStore = makePgStore({ withClient: (fn) => fn(frisch) });
  await frischerStore.init();
  const ausVorlage = await makePgTestStore();

  const erwartet = await beschreibung(frisch);
  const erhalten = await beschreibung(ausVorlage.db);
  assert.ok(erwartet.daten.tenant.length > 0, "frische Seite: keine Owner-Zeile in tenant gelesen");
  assert.ok(
    erhalten.daten.tenant.length > 0,
    "Vorlagen-Seite: keine Owner-Zeile in tenant gelesen",
  );
  for (const bereich of Object.keys(KATALOG_ABFRAGEN_SCHEMA_PUBLIC)) {
    assert.deepEqual(erhalten.katalog[bereich], erwartet.katalog[bereich], `Katalog: ${bereich}`);
  }
  assert.deepEqual(erhalten.daten, erwartet.daten);
});

test("Versionstabelle: nach init gibt es schema_migrations mit version, name und checksum", async () => {
  const frisch = await neueTestdatenbank();
  const frischerStore = makePgStore({ withClient: (fn) => fn(frisch) });
  await frischerStore.init();

  const { rows } = await frisch.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'schema_migrations' ORDER BY column_name",
  );
  assert.deepEqual(
    rows.map((zeile) => zeile.column_name),
    ["checksum", "name", "version"],
  );
});
