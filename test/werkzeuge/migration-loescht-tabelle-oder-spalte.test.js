import assert from "node:assert/strict";
import { test } from "node:test";

import { loeschtTabelleOderSpalte } from "../../tools/deploy-weg/ausrollen.mjs";

for (const sql of [
  "DROP TABLE a;",
  "drop table if exists a;",
  "DROP\n  TABLE a;",
  "DROP SCHEMA x CASCADE;",
  "ALTER TABLE a DROP COLUMN b;",
  "ALTER TABLE a DROP COLUMN IF EXISTS b;",
  "ALTER TABLE a DROP b;",
  "ALTER TABLE a DROP IF EXISTS b;",
  'ALTER TABLE a DROP "b";',
  "ALTER TABLE a\n  ADD COLUMN c text,\n  DROP b;",
  "ALTER TABLE a DROP CONSTRAINT a_b_check, DROP b;",
  "ALTER TABLE a RENAME TO c;",
  "ALTER TABLE a RENAME COLUMN b TO c;",
  "ALTER TABLE a RENAME b TO c;",
  "ALTER TABLE a SET SCHEMA b;",
  "CREATE TABLE c (id int);\nDROP TABLE a;",
  "SELECT '--'; DROP TABLE a;",
]) {
  test(`Der laufenden Version fehlt danach eine Tabelle oder Spalte: ${JSON.stringify(sql)}`, () => {
    assert.equal(loeschtTabelleOderSpalte(sql), true);
  });
}

for (const sql of [
  "CREATE TABLE a (id int);",
  "ALTER TABLE a ADD COLUMN b text;",
  "DROP TRIGGER IF EXISTS t ON a;",
  "DROP FUNCTION IF EXISTS f;",
  "DROP INDEX IF EXISTS a_b;",
  "DROP POLICY IF EXISTS p ON a;",
  "ALTER TABLE a DROP CONSTRAINT IF EXISTS a_b_check;",
  "ALTER TABLE a ALTER COLUMN b DROP NOT NULL;",
  "ALTER TABLE a ALTER COLUMN b DROP DEFAULT;",
  "ALTER TABLE a ADD COLUMN b text;\nDROP TRIGGER t ON a;",
  "UPDATE a SET b = 1;",
  "-- DROP TABLE a;\nCREATE TABLE c (id int);",
  "/* ALTER TABLE a\n DROP COLUMN b; */\nCREATE TABLE c (id int);",
]) {
  test(`Der laufenden Version fehlt danach keine Tabelle oder Spalte: ${JSON.stringify(sql)}`, () => {
    assert.equal(loeschtTabelleOderSpalte(sql), false);
  });
}
