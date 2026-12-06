import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ORDNER = "src/db/migrations";
const FREIGEGEBEN = "0041_anruf_versandmarken_loeschen.sql";
const ROT = 1;
const KOPF = "SET LOCAL lock_timeout = '500ms';\nSET LOCAL statement_timeout = '30s';\n\n";
const DREI = [
  "ALTER TABLE call DROP COLUMN IF EXISTS summary_sms_sent_at;",
  "ALTER TABLE call DROP COLUMN IF EXISTS summary_mail_sent_at;",
  "ALTER TABLE call DROP COLUMN IF EXISTS not_placed_mail_sent_at;",
];
const BASIS_DATEIEN = { [`${ORDNER}/0001_t.sql`]: "SET LOCAL lock_timeout = '2s';\nSET LOCAL statement_timeout = '30s';\nCREATE TABLE t (x int, y int);\n" };

function lauf(repo, basis, wurzel = WURZEL) {
  const ergebnis = runIn(repo, process.execPath, [join(wurzel, "tools/pruefen.mjs"), "migrationen", "--basis", basis]);
  return { status: ergebnis.status, ausgabe: `${ergebnis.stdout}${ergebnis.stderr}` };
}

function mitNeuen(context, neu, wurzel = WURZEL) {
  const repo = probeRepository(context, BASIS_DATEIEN);
  const basis = runIn(repo, "git", ["rev-parse", "HEAD"]).stdout.trim();
  writeFiles(repo, neu);
  commitAll(repo, "Stand");
  return lauf(repo, basis, wurzel);
}

const migration = (name, zeilen) => ({ [`${ORDNER}/${name}`]: `${KOPF}${zeilen.join("\n")}\n` });

test("Genau die drei freigegebenen DROP COLUMN in 0041 sind grün", (context) => {
  const ergebnis = mitNeuen(context, migration(FREIGEGEBEN, DREI));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Dieselben drei Zeilen in einer anderen Datei sind rot und nennen Regel und Datei", (context) => {
  const ergebnis = mitNeuen(context, migration("0041_anders.sql", DREI));
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /ban-drop-column/);
  assert.match(ergebnis.ausgabe, /0041_anders\.sql/);
});

test("Eine andere oder zusätzliche Spalte in 0041 ist rot", (context) => {
  const faelle = [
    [...DREI, "ALTER TABLE call DROP COLUMN IF EXISTS summary;"],
    [...DREI.slice(0, 2), "ALTER TABLE call DROP COLUMN IF EXISTS billed_at;"],
    [...DREI.slice(0, 2), "ALTER TABLE tenant DROP COLUMN IF EXISTS not_placed_mail_sent_at;"],
    [...DREI.slice(0, 2), "ALTER TABLE call DROP COLUMN not_placed_mail_sent_at;"],
    [...DREI.slice(0, 2), "SELECT 1; ALTER TABLE call DROP COLUMN IF EXISTS not_placed_mail_sent_at;"],
    [...DREI.slice(0, 2), "ALTER TABLE call DROP COLUMN IF EXISTS not_placed_mail_sent_at, DROP COLUMN IF EXISTS billed_at;"],
  ];
  for (const zeilen of faelle) {
    const ergebnis = mitNeuen(context, migration(FREIGEGEBEN, zeilen));
    assert.equal(ergebnis.status, ROT, zeilen.join(" | "));
    assert.match(ergebnis.ausgabe, /ban-drop-column/, zeilen.join(" | "));
  }
});

test("Eine andere Squawk-Regel in 0041 ist rot und nennt ihre Regel", (context) => {
  const ergebnis = mitNeuen(context, migration(FREIGEGEBEN, [...DREI, "ALTER TABLE call ADD COLUMN IF NOT EXISTS zusatz int;"]));
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /prefer-bigint-over-int/);
});

test("squawk-ignore in 0041 ist rot", (context) => {
  const ergebnis = mitNeuen(context, migration(FREIGEGEBEN, ["-- squawk-ignore ban-drop-column", ...DREI]));
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /Freigabe von Antonio/);
});

test("Ein Syntaxfehler neben den drei Zeilen in 0041 ist rot", (context) => {
  const ergebnis = mitNeuen(context, migration(FREIGEGEBEN, [...DREI, "ALTER TABEL t ADD;"]));
  assert.equal(ergebnis.status, ROT);
});

function mitFalschemSquawk(context, ausgabe, status) {
  const kopie = mkdtempSync(join(tmpdir(), "werkzeuge-"));
  context.after(() => rmSync(kopie, { recursive: true, force: true }));
  cpSync(join(WURZEL, "tools"), join(kopie, "tools"), { recursive: true });
  mkdirSync(join(kopie, "node_modules/.bin"), { recursive: true });
  const programm = join(kopie, "node_modules/.bin/squawk");
  writeFileSync(programm, `#!/bin/sh\nprintf '%s' '${ausgabe}'\nexit ${status}\n`);
  chmodSync(programm, 0o755);
  return mitNeuen(context, migration(FREIGEGEBEN, DREI), kopie);
}

test("Eine nicht lesbare oder leere Squawk-Ausgabe bei Exit 1 ist rot, auch mit den drei freigegebenen Zeilen", (context) => {
  for (const ausgabe of ["kein json", "", "{}"]) {
    const ergebnis = mitFalschemSquawk(context, ausgabe, 1);
    assert.equal(ergebnis.status, ROT, ausgabe);
    assert.match(ergebnis.ausgabe, /Squawk/, ausgabe);
  }
});

test("Eine leere Squawk-Ausgabe bei Exit 0 ist grün", (context) => {
  const ergebnis = mitFalschemSquawk(context, "", 0);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});
