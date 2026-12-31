import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ORDNER = "src/db/migrations";
const ROT = 1;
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

function dateienJeFall(faelle, ersteNummer) {
  return faelle.map(([fall, sql], stelle) => ({ fall, sql, datei: `00${ersteNummer + stelle}_fall_ohne_transaktion.sql` }));
}

const alsMigrationen = (faelle) => Object.assign({}, ...faelle.map(({ datei, sql }) => migration(datei, sql)));

const zeilenZu = ({ ausgabe }, datei) => ausgabe.split("\n").filter((zeile) => zeile.includes(`${ORDNER}/${datei}`));

const nichtErlaubteZeilen = (ergebnis, datei) =>
  zeilenZu(ergebnis, datei)
    .filter((zeile) => zeile.includes("nicht erlaubt"))
    .map((zeile) => Number(/\.sql:(\d+): /.exec(zeile)?.[1]));

const ERLAUBT = dateienJeFall([
  ["Fristen, Leerzeile und zwei Indizes", `${FRISTEN}\n${INDEX}${TEILINDEX}`],
  ["höchste und kürzeste Frist, COLLATE \"C\", Teilindex auf einen Status", "SET lock_timeout = '300s';\nSET statement_timeout = '1s';\nCREATE INDEX CONCURRENTLY IF NOT EXISTS t_z_idx ON t (x, y COLLATE \"C\");\nCREATE INDEX CONCURRENTLY IF NOT EXISTS t_a_idx ON t (x) WHERE status = 'active';\n"],
  ["Teilindex auf Zeilen, deren JSON-Spalte einen Schlüssel enthält", `${FRISTEN}CREATE INDEX CONCURRENTLY IF NOT EXISTS t_beleg_idx ON t (y COLLATE "C") WHERE result ? 'evidence';\n`],
  ["Ziffern im Namen der ersten und einer weiteren Spalte", `${FRISTEN}CREATE INDEX CONCURRENTLY IF NOT EXISTS t_from_e164_idx ON t (from_e164) WHERE status = 'active';\nCREATE INDEX CONCURRENTLY IF NOT EXISTS t_x_to_e164_idx ON t (x, to_e164 DESC);\n`],
  ["schlimmster Fall genau an der Startfrist von 300 s", `${LOCK}SET statement_timeout = '75s';\n${INDEX}${TEILINDEX}`],
], 10);

test("Erlaubte Migrationen ohne Transaktion sind grün, auch neben einer gewöhnlichen Migration in Transaktion", (context) => {
  const gewoehnlich = migration("0020_y.sql", `${KOPF_IN_TRANSAKTION}ALTER TABLE t ADD COLUMN z bigint;\n`);
  const ergebnis = mitNeuen(context, { ...alsMigrationen(ERLAUBT), ...gewoehnlich });
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Neben einer Migration ohne Transaktion prüft Squawk die übrigen Migrationen weiter in Transaktion", (context) => {
  const ohne = migration("0010_x_ohne_transaktion.sql", `${FRISTEN}${INDEX}`);
  const ergebnis = mitNeuen(context, { ...ohne, ...migration("0011_y.sql", `${KOPF_IN_TRANSAKTION}${TEILINDEX}`) });
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(zeilenZu(ergebnis, "0011_y.sql").join("\n"), /ban-concurrent-index-creation-in-transaction/);
});

const VERBOTENE_ZEILEN = [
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

const VERBOTEN = dateienJeFall(VERBOTENE_ZEILEN.map(([fall, zeilen]) => [fall, `${FRISTEN}${zeilen}${INDEX}`]), 10);
const FUENFTE_ZEILE_VERBOTEN = "0040_fuenfte_zeile_ohne_transaktion.sql";
const UEBER_DER_STARTFRIST = dateienJeFall([
  ["76 s mit zwei Indizes", `${LOCK}SET statement_timeout = '76s';\n${INDEX}${TEILINDEX}`],
  ["eine spätere, höhere Frist zählt", `SET lock_timeout = '10s';\nSET statement_timeout = '12s';\n${INDEX}SET statement_timeout = '300s';\n${TEILINDEX}CREATE INDEX CONCURRENTLY IF NOT EXISTS t_c_idx ON t (y);\n`],
], 50);
const OHNE_LOCK = "0060_ohne_lock_ohne_transaktion.sql";
const OHNE_STATEMENT = "0061_ohne_statement_ohne_transaktion.sql";

test("Unerlaubte Migrationen ohne Transaktion sind rot, und jede Datei wird mit ihrem eigenen Grund genannt", async (context) => {
  const ergebnis = mitNeuen(context, {
    ...alsMigrationen([...VERBOTEN, ...UEBER_DER_STARTFRIST]),
    ...migration(FUENFTE_ZEILE_VERBOTEN, `${FRISTEN}\n${INDEX}UPDATE t SET x = 1;\n`),
    ...migration(OHNE_LOCK, `${STATEMENT}${INDEX}`),
    ...migration(OHNE_STATEMENT, `${LOCK}${INDEX}${TEILINDEX}`),
  });
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);

  for (const { fall, datei } of VERBOTEN) {
    await context.test(`verbotene Zeile: ${fall}`, () => assert.equal(nichtErlaubteZeilen(ergebnis, datei)[0], 3, zeilenZu(ergebnis, datei).join("\n")));
  }
  await context.test("nur die verbotene Zeile wird genannt, die erlaubten davor nicht", () => assert.deepEqual(nichtErlaubteZeilen(ergebnis, FUENFTE_ZEILE_VERBOTEN), [5]));
  for (const { fall, datei } of UEBER_DER_STARTFRIST) {
    await context.test(`über der Startfrist von 300 s: ${fall}`, () => assert.match(zeilenZu(ergebnis, datei).join("\n"), /Startfrist/));
  }
  await context.test("ohne lock_timeout nennt Squawk die fehlende Frist", () => assert.match(zeilenZu(ergebnis, OHNE_LOCK).join("\n"), /require-lock-timeout/));
  await context.test("ohne statement_timeout nennt nur Squawk die fehlende Frist, nicht die Startfrist", () => {
    const zeilen = zeilenZu(ergebnis, OHNE_STATEMENT).join("\n");
    assert.match(zeilen, /require-statement-timeout/);
    assert.doesNotMatch(zeilen, /Startfrist/);
  });
});
