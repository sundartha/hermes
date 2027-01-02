import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { makePgStore, makePgTestStore, migrationenStarten } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

test("Scheitert eine Migration beim Start, nennt die Meldung ihre Datei und den Grund der Datenbank", async (t) => {
  const { db } = await makePgTestStore();
  await db.query("DELETE FROM schema_migrations WHERE version = 2");
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "schema_migrations", bei: "INSERT" });
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };

  await assert.rejects(makePgStore(runner).init(), { message: `Migration fehlgeschlagen (0002_versionstabelle.sql): ${stoerung.meldung}` });
  await stoerung.beheben();
});

const VERSIONSTABELLE = "CREATE TABLE schema_migrations (version BIGINT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL);\n";

for (const { fall, dateien, meldung } of [
  {
    fall: "beim ersten Aufbau einer leeren Datenbank",
    dateien: { "0001_teilt_durch_null.sql": "SELECT 1/0;\n" },
    meldung: "Migration fehlgeschlagen (0001_teilt_durch_null.sql): division by zero",
  },
  {
    fall: "in einer Datei, die ohne Transaktion läuft",
    dateien: {
      "0001_versionstabelle.sql": VERSIONSTABELLE,
      "0002_index_ohne_transaktion.sql": "CREATE INDEX CONCURRENTLY IF NOT EXISTS fehlt_idx ON fehlt (id);\n",
    },
    meldung: 'Migration fehlgeschlagen (0002_index_ohne_transaktion.sql): relation "fehlt" does not exist',
  },
]) {
  test(`Scheitert eine Migration ${fall}, nennt die Meldung ihre Datei und den Grund der Datenbank`, async (t) => {
    const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-"));
    t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
    for (const [name, sql] of Object.entries(dateien)) fs.writeFileSync(path.join(ordner, name), sql);

    await assert.rejects(migrationenStarten(await neueTestdatenbank(), ordner), { message: meldung });
  });
}

test("Steht eine Migration unter einem anderen Namen in der Datenbank als ihre Datei, bricht der Start ab und nennt beide", async () => {
  const { db } = await makePgTestStore();
  await db.query("UPDATE schema_migrations SET name = '0002_alter_name' WHERE version = 2");

  await assert.rejects(migrationenStarten(db), { message: "Migration 0002_versionstabelle.sql steht unter dem Namen 0002_alter_name in schema_migrations" });
});
