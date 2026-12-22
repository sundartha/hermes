import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { probeRepository, runIn } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ORDNER = "src/db/migrations";
const MIGRATE_OHNE_LISTE =
  'const MIGRATIONSORDNER = path.join(__dirname, "migrations");\nexport function migrate() { return migrationenLesen(MIGRATIONSORDNER); }\n';

function pruefen(context, dateien) {
  const repo = probeRepository(context, dateien);
  const basis = runIn(repo, "git", ["rev-parse", "HEAD"]).stdout.trim();
  const lauf = runIn(repo, process.execPath, [join(WURZEL, "tools/pruefen.mjs"), "migrationen", "--basis", basis]);
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

const ORDNER_MIT_LUECKE_UND_ZEITPUNKT = {
  [`${ORDNER}/0001_a.sql`]: "SELECT 1;\n",
  [`${ORDNER}/0003_c.sql`]: "SELECT 1;\n",
  [`${ORDNER}/20261222120000_d.sql`]: "SELECT 1;\n",
};

const FAELLE = [
  ["migrate.js ohne Liste von Migrationsnamen", { "src/db/migrate.js": MIGRATE_OHNE_LISTE, ...ORDNER_MIT_LUECKE_UND_ZEITPUNKT }],
  ["ohne migrate.js", ORDNER_MIT_LUECKE_UND_ZEITPUNKT],
];

for (const [fall, dateien] of FAELLE) {
  test(`Ordner mit Lücke und Zeitpunkt, ${fall}: ohne geänderte Migration ist die Prüfung grün`, (context) => {
    const ergebnis = pruefen(context, dateien);
    assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
    assert.match(ergebnis.ausgabe, /Migrationen: keine geänderte Migration\./);
  });
}
