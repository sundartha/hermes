import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ORDNER = "src/db/migrations";
const ROT = 1;
const NAME = "0010_x_ohne_transaktion.sql";
const LOCK = "SET lock_timeout = '120s';\n";
const STATEMENT = "SET statement_timeout = '60s';\n";
const FRISTEN = `${LOCK}${STATEMENT}`;
const INDEX = "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x);\n";
const TEILINDEX = "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_y_idx ON t (x, y DESC) WHERE y = 1;\n";
const KOPF_IN_TRANSAKTION = "SET LOCAL lock_timeout = '2s';\nSET LOCAL statement_timeout = '30s';\n";
const BASIS_DATEIEN = { [`${ORDNER}/0001_t.sql`]: `${KOPF_IN_TRANSAKTION}CREATE TABLE t (x int, y int);\n` };

function schritt(repo, basis) {
  const lauf = runIn(repo, process.execPath, [join(WURZEL, "tools/pruefen.mjs"), "migrationen", "--basis", basis]);
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

function mitNeuen(context, neu) {
  const repo = probeRepository(context, BASIS_DATEIEN);
  const basis = runIn(repo, "git", ["rev-parse", "HEAD"]).stdout.trim();
  writeFiles(repo, neu);
  commitAll(repo, "Stand");
  return schritt(repo, basis);
}

function migration(name, inhalt) {
  return { [`${ORDNER}/${name}`]: inhalt };
}

function zeileNichtErlaubt(name, zeile) {
  return new RegExp(`${name.replaceAll(".", "\\.")}:${zeile}: [^\\n]*nicht erlaubt`);
}

test("Eine Migration ohne Transaktion mit Fristen und CREATE INDEX CONCURRENTLY IF NOT EXISTS ist grün", (context) => {
  const ergebnis = mitNeuen(context, migration(NAME, `${FRISTEN}\n${INDEX}${TEILINDEX}`));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Fristen bis zur Startfrist, COLLATE \"C\" und ein Teilindex auf einen Status sind ohne Transaktion grün", (context) => {
  const zeilen = [
    "SET lock_timeout = '300s';",
    "SET statement_timeout = '1s';",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_z_idx ON t (x, y COLLATE \"C\");",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_a_idx ON t (x) WHERE status = 'active';",
  ];
  const ergebnis = mitNeuen(context, migration(NAME, `${zeilen.join("\n")}\n`));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Ein Teilindex auf Zeilen, deren JSON-Spalte einen Schlüssel enthält, ist ohne Transaktion grün", (context) => {
  const index = "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_beleg_idx ON t (y COLLATE \"C\") WHERE result ? 'evidence';\n";
  const ergebnis = mitNeuen(context, migration(NAME, `${FRISTEN}${index}`));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Ein Index auf Spalten mit Ziffern im Namen ist ohne Transaktion grün, als erste und als weitere Spalte", (context) => {
  const zeilen = [
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_from_e164_idx ON t (from_e164) WHERE status = 'active';",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_to_e164_idx ON t (x, to_e164 DESC);",
  ];
  const ergebnis = mitNeuen(context, migration(NAME, `${FRISTEN}${zeilen.join("\n")}\n`));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

const NICHT_ERLAUBT = [
  ["Spalte anlegen", "ALTER TABLE t ADD COLUMN z int;\n"],
  ["Zeilen ändern", "UPDATE t SET x = 1;\n"],
  ["Index ohne CONCURRENTLY", "CREATE INDEX t_x ON t (x);\n"],
  ["Kommentar", "-- Indizes je Kunde\n"],
  ["squawk-ignore", "-- squawk-ignore require-concurrent-index-creation\n"],
  ["umbrochene Anweisung", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx\n  ON t (x);\n"],
  ["zwei Anweisungen in einer Zeile", `${INDEX.trimEnd()} ${TEILINDEX}`],
  ["Index ohne IF NOT EXISTS", "CREATE INDEX CONCURRENTLY t_x_idx ON t (x);\n"],
  ["Frist ohne Einheit s", "SET lock_timeout = '2000';\n"],
  ["lock_timeout 0s schaltet die Frist ab", "SET lock_timeout = '0s';\n"],
  ["statement_timeout 0s schaltet die Frist ab", "SET statement_timeout = '0s';\n"],
  ["lock_timeout über der Startfrist", "SET lock_timeout = '301s';\n"],
  ["statement_timeout über der Startfrist", "SET statement_timeout = '301s';\n"],
  ["Blockkommentar in der Spaltenliste", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x /* squawk-ignore require-concurrent-index-creation */);\n"],
  ["Blockkommentar in der Bedingung", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WHERE x = 1 /* squawk-ignore */;\n"],
  ["Ausdruck als erste Spalte", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (lower(from_e164));\n"],
  ["Ausdruck als weitere Spalte", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x, lower(to_e164));\n"],
  ["TABLESPACE", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) TABLESPACE fremd;\n"],
  ["WITH-Optionen", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WITH (fillfactor = 10);\n"],
  ["INCLUDE", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) INCLUDE (y);\n"],
  ["Schlüsselbedingung ohne CONCURRENTLY", "CREATE INDEX IF NOT EXISTS t_x_idx ON t (x) WHERE result ? 'evidence';\n"],
  ["Schlüsselbedingung ohne IF NOT EXISTS", "CREATE INDEX CONCURRENTLY t_x_idx ON t (x) WHERE result ? 'evidence';\n"],
  ["Schlüssel ohne Anführungszeichen", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WHERE result ? evidence;\n"],
  ["einer von mehreren Schlüsseln", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WHERE result ?| '{evidence}';\n"],
  ["Schlüsselbedingung mit weiterer Bedingung", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WHERE result ? 'evidence' AND x = 1;\n"],
  ["Blockkommentar nach der Schlüsselbedingung", "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_idx ON t (x) WHERE result ? 'evidence' /* squawk-ignore */;\n"],
];

test("Jede andere Zeile in einer Migration ohne Transaktion ist rot und nennt Datei und Zeile", (context) => {
  for (const [fall, zeilen] of NICHT_ERLAUBT) {
    const ergebnis = mitNeuen(context, migration(NAME, `${FRISTEN}${zeilen}${INDEX}`));
    assert.equal(ergebnis.status, ROT, `${fall}: ${ergebnis.ausgabe}`);
    assert.match(ergebnis.ausgabe, zeileNichtErlaubt(NAME, 3), fall);
  }
});

test("Erlaubte Zeilen werden in einer Migration ohne Transaktion nicht gemeldet", (context) => {
  const ergebnis = mitNeuen(context, migration(NAME, `${FRISTEN}\n${INDEX}UPDATE t SET x = 1;\n`));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, zeileNichtErlaubt(NAME, 5));
  for (const zeile of [1, 2, 3, 4]) assert.doesNotMatch(ergebnis.ausgabe, zeileNichtErlaubt(NAME, zeile), `Zeile ${zeile}`);
});

test("Squawk verlangt auch ohne Transaktion beide Fristen", (context) => {
  const faelle = [
    ["ohne lock_timeout", `${STATEMENT}${INDEX}`, "require-lock-timeout"],
    ["ohne statement_timeout", `${LOCK}${INDEX}`, "require-statement-timeout"],
  ];
  for (const [fall, sql, regel] of faelle) {
    const ergebnis = mitNeuen(context, migration(NAME, sql));
    assert.equal(ergebnis.status, ROT, `${fall}: ${ergebnis.ausgabe}`);
    assert.match(ergebnis.ausgabe, new RegExp(regel), fall);
  }
});

test("Ohne die Endung bleibt CREATE INDEX CONCURRENTLY in einer Migration rot", (context) => {
  const ergebnis = mitNeuen(context, migration("0010_x.sql", `${KOPF_IN_TRANSAKTION}${INDEX}`));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /ban-concurrent-index-creation-in-transaction/);
});

test("Neben einer Migration ohne Transaktion prüft Squawk die übrigen Migrationen weiter in Transaktion", (context) => {
  const ohne = migration(NAME, `${FRISTEN}${INDEX}`);
  const sauber = mitNeuen(context, { ...ohne, ...migration("0011_y.sql", `${KOPF_IN_TRANSAKTION}ALTER TABLE t ADD COLUMN z bigint;\n`) });
  assert.equal(sauber.status, 0, sauber.ausgabe);
  const mitIndex = mitNeuen(context, { ...ohne, ...migration("0011_y.sql", `${KOPF_IN_TRANSAKTION}${TEILINDEX}`) });
  assert.equal(mitIndex.status, ROT, mitIndex.ausgabe);
  assert.match(mitIndex.ausgabe, /ban-concurrent-index-creation-in-transaction/);
  assert.match(mitIndex.ausgabe, /0011_y\.sql/);
});

function startfristGemeldet(name) {
  return new RegExp(`${name.replaceAll(".", "\\.")}: [^\\n]*Startfrist`);
}

function mitStatementFrist(frist, indizes) {
  return `${LOCK}SET statement_timeout = '${frist}';\n${indizes.join("")}`;
}

test("Eine Migration ohne Transaktion, deren schlimmster Fall über der Startfrist von 300 s liegt, ist rot", (context) => {
  const ergebnis = mitNeuen(context, migration(NAME, mitStatementFrist("76s", [INDEX, TEILINDEX])));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, startfristGemeldet(NAME));
});

test("Eine Migration ohne Transaktion, deren schlimmster Fall genau die Startfrist von 300 s erreicht, ist grün", (context) => {
  const ergebnis = mitNeuen(context, migration(NAME, mitStatementFrist("75s", [INDEX, TEILINDEX])));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.doesNotMatch(ergebnis.ausgabe, /Startfrist/);
});

test("Eine spätere, höhere statement_timeout zählt für den schlimmsten Fall der Startfrist", (context) => {
  const zeilen = [
    "SET lock_timeout = '10s';",
    "SET statement_timeout = '12s';",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_a_idx ON t (x);",
    "SET statement_timeout = '300s';",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_b_idx ON t (y);",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS t_c_idx ON t (x, y);",
  ];
  const ergebnis = mitNeuen(context, migration(NAME, `${zeilen.join("\n")}\n`));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, startfristGemeldet(NAME));
});

test("Ohne statement_timeout meldet nur Squawk die fehlende Frist, nicht die Startfrist", (context) => {
  const ergebnis = mitNeuen(context, migration(NAME, `${LOCK}${INDEX}${TEILINDEX}`));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /require-statement-timeout/);
  assert.doesNotMatch(ergebnis.ausgabe, /Startfrist/);
});
