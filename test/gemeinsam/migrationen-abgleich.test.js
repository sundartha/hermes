import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { makePgTestStore, migrationenStarten } from "../pg-helpers.js";

const ECHTER_ORDNER = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const FALSCHE_PRUEFSUMME = "0".repeat(64);
const KAPUTT = "20991231120000";

async function datenbankAufHeutigemStand() {
  const { db } = await makePgTestStore();
  return db;
}

async function eintrag(db, version) {
  const { rows } = await db.query("SELECT name, checksum FROM schema_migrations WHERE version = $1", [version]);
  return rows;
}

test("Weicht die Prüfsumme einer eingetragenen Migration ab, bricht der Start ab und nennt die Datei", async () => {
  const db = await datenbankAufHeutigemStand();
  await db.query("UPDATE schema_migrations SET checksum = $1 WHERE version = 1", [FALSCHE_PRUEFSUMME]);
  await assert.rejects(migrationenStarten(db), /0001_ausgang\.sql/);
});

test("Scheitert eine neue Migration, bricht der Start ab, nennt die Datei und trägt sie nicht ein", async (t) => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "migrationen-abgleich-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  fs.cpSync(ECHTER_ORDNER, ordner, { recursive: true });
  fs.writeFileSync(path.join(ordner, `${KAPUTT}_kaputt.sql`), "SELECT 1/0;\n");
  const db = await datenbankAufHeutigemStand();

  await assert.rejects(migrationenStarten(db, ordner), /20991231120000_kaputt\.sql/);

  assert.deepEqual(await eintrag(db, KAPUTT), []);
});

test("Ein Eintrag, zu dem es keine Datei mehr gibt, bricht den Start nicht ab und bleibt stehen", async () => {
  const db = await datenbankAufHeutigemStand();
  await db.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (99, '0099_spaeter', $1)", [FALSCHE_PRUEFSUMME]);

  await migrationenStarten(db);

  assert.deepEqual(await eintrag(db, 99), [{ name: "0099_spaeter", checksum: FALSCHE_PRUEFSUMME }]);
});

test("Steht unter einer vorhandenen Nummer ein anderer Name, bricht der Start ab und nennt die Datei", async () => {
  const db = await datenbankAufHeutigemStand();
  await db.query("UPDATE schema_migrations SET name = '0009_spaeter' WHERE version = 9");
  await assert.rejects(migrationenStarten(db), /0009_mandant_stand\.sql/);
});
