import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ORDNER = "src/db/migrations";
const ROT = 1;
const KOPF = "SET LOCAL lock_timeout = '2s';\nSET LOCAL statement_timeout = '30s';\n";
const SAUBER = `${KOPF}
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS stand BIGINT NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION tenant_stand_erhoehen() RETURNS trigger AS $$
BEGIN
  NEW.stand := OLD.stand + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tenant_stand ON tenant;
CREATE TRIGGER tenant_stand BEFORE UPDATE ON tenant
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION tenant_stand_erhoehen();
`;
const ALTLAST = `${KOPF}CREATE TABLE altlast (x int);\nALTER TABLE altlast DROP COLUMN x;\n`;
const BASIS_DATEIEN = { [`${ORDNER}/0001_t.sql`]: `${KOPF}CREATE TABLE t (x int, y int);\n` };
const GIT_IDENTITAET = ["-c", "user.name=Probe", "-c", "user.email=probe@example.invalid", "-c", "core.hooksPath=/dev/null"];

function basisVon(repo) {
  return runIn(repo, "git", ["rev-parse", "HEAD"]).stdout.trim();
}

function schritt(repo, basis, wurzel = WURZEL) {
  const lauf = runIn(repo, process.execPath, [join(wurzel, "tools/pruefen.mjs"), "migrationen", "--basis", basis]);
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

function mitNeuen(context, neu, basisDateien = BASIS_DATEIEN) {
  const repo = probeRepository(context, basisDateien);
  const basis = basisVon(repo);
  writeFiles(repo, neu);
  commitAll(repo, "Stand");
  return schritt(repo, basis);
}

function migration(name, inhalt) {
  return { [`${ORDNER}/${name}`]: inhalt };
}

test("Neue Migration mit DROP COLUMN ist rot und nennt Regel und Datei", (context) => {
  const ergebnis = mitNeuen(context, migration("0010_x.sql", `${KOPF}ALTER TABLE t DROP COLUMN x;\n`));
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /ban-drop-column/);
  assert.match(ergebnis.ausgabe, /0010_x\.sql/);
});

test("Neue Migration wie 0009 ist grün", (context) => {
  const ergebnis = mitNeuen(context, migration("0010_x.sql", SAUBER));
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

const GEBOTE = [
  ["DROP TABLE", `${KOPF}DROP TABLE t;\n`, "ban-drop-table"],
  ["Spaltentyp ändern", `${KOPF}ALTER TABLE t ALTER COLUMN x TYPE bigint;\n`, "changing-column-type"],
  ["Index ohne CONCURRENTLY", `${KOPF}CREATE INDEX t_x ON t (x);\n`, "require-concurrent-index-creation"],
  ["CHECK ohne NOT VALID", `${KOPF}ALTER TABLE t ADD CONSTRAINT c CHECK (x > 0);\n`, "constraint-missing-not-valid"],
  ["NOT NULL ohne Vorgabe", `${KOPF}ALTER TABLE t ADD COLUMN z int NOT NULL;\n`, "adding-required-field"],
  ["ohne lock_timeout", "SET LOCAL statement_timeout = '30s';\nALTER TABLE t ADD COLUMN z int;\n", "require-lock-timeout"],
  ["ohne statement_timeout", "SET LOCAL lock_timeout = '2s';\nALTER TABLE t ADD COLUMN z int;\n", "require-statement-timeout"],
  ["CREATE INDEX CONCURRENTLY in Transaktion", `${KOPF}CREATE INDEX CONCURRENTLY t_x ON t (x);\n`, "ban-concurrent-index-creation-in-transaction"],
];

test("Gefährliche Migrationen sind rot und nennen ihre Regel", (context) => {
  for (const [fall, sql, regel] of GEBOTE) {
    const ergebnis = mitNeuen(context, migration("0010_x.sql", sql));
    assert.equal(ergebnis.status, ROT, fall);
    assert.match(ergebnis.ausgabe, new RegExp(regel), fall);
  }
});

test("Squawk-rote Altlast im Stand und der Basis zählt nicht, nur die geänderten Dateien", (context) => {
  const basisDateien = migration("0005_altlast.sql", ALTLAST);
  const ergebnis = mitNeuen(context, migration("0010_x.sql", SAUBER), basisDateien);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("squawk-ignore in einer neuen Migration ist ein Befund und braucht die Freigabe", (context) => {
  const faelle = [
    `${KOPF}-- squawk-ignore ban-drop-column\nALTER TABLE t DROP COLUMN x;\n`,
    `${KOPF}-- squawk-ignore-file\nALTER TABLE t DROP COLUMN x;\n`,
    `${KOPF}-- SQUAWK-IGNORE ban-drop-column\nALTER TABLE t DROP COLUMN x;\n`,
    `${KOPF}/* squawk-ignore */\nALTER TABLE t ADD COLUMN z int;\n`,
  ];
  for (const sql of faelle) {
    const ergebnis = mitNeuen(context, migration("0010_x.sql", sql));
    assert.equal(ergebnis.status, ROT, sql);
    assert.match(ergebnis.ausgabe, /squawk-ignore/i, sql);
    assert.match(ergebnis.ausgabe, /Freigabe von Antonio/, sql);
  }
});

test("Ohne geänderte Migration ist der Schritt grün", (context) => {
  const repo = probeRepository(context, BASIS_DATEIEN);
  writeFiles(repo, { "README.md": "x\n" });
  const basis = basisVon(repo);
  commitAll(repo, "Stand");
  const ergebnis = schritt(repo, basis);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /keine geänderte Migration/);
});

test("Ein ungültiger --basis ist rot", (context) => {
  const repo = probeRepository(context, BASIS_DATEIEN);
  const ergebnis = schritt(repo, "0000000");
  assert.equal(ergebnis.status, ROT);
});

test("Eine neue Migration mit Syntaxfehler ist rot", (context) => {
  const ergebnis = mitNeuen(context, migration("0010_x.sql", `${KOPF}ALTER TABEL t ADD;\n`));
  assert.equal(ergebnis.status, ROT);
});

test("Fehlt das Programm squawk, ist der Schritt rot und nennt npm ci", (context) => {
  const kopie = mkdtempSync(join(tmpdir(), "werkzeuge-"));
  context.after(() => rmSync(kopie, { recursive: true, force: true }));
  cpSync(join(WURZEL, "tools"), join(kopie, "tools"), { recursive: true });
  const repo = probeRepository(context, BASIS_DATEIEN);
  const basis = basisVon(repo);
  writeFiles(repo, migration("0010_x.sql", SAUBER));
  commitAll(repo, "Stand");
  const ergebnis = schritt(repo, basis, kopie);
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /npm ci/);
});

test("Eine geänderte bestehende Migration mit DROP COLUMN ist rot", (context) => {
  const repo = probeRepository(context, BASIS_DATEIEN);
  const basis = basisVon(repo);
  writeFiles(repo, migration("0001_t.sql", `${KOPF}ALTER TABLE t DROP COLUMN x;\n`));
  commitAll(repo, "Stand");
  const ergebnis = schritt(repo, basis);
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /ban-drop-column/);
});

test("Eine umbenannte Migration mit DROP COLUMN ist rot", (context) => {
  const repo = probeRepository(context, BASIS_DATEIEN);
  const basis = basisVon(repo);
  runIn(repo, "git", ["mv", `${ORDNER}/0001_t.sql`, `${ORDNER}/0002_t.sql`]);
  writeFiles(repo, migration("0002_t.sql", `${KOPF}CREATE TABLE t (x int, y int);\nALTER TABLE t DROP COLUMN x;\n`));
  commitAll(repo, "Stand");
  assert.equal(runIn(repo, "git", [...GIT_IDENTITAET, "diff", "--name-status", "-M", basis, "HEAD"]).stdout.startsWith("R"), true);
  const ergebnis = schritt(repo, basis);
  assert.equal(ergebnis.status, ROT);
  assert.match(ergebnis.ausgabe, /ban-drop-column/);
});

test("Die Endung .SQL wird geprüft und .sql.txt ist ein Befund", (context) => {
  const gross = mitNeuen(context, migration("0010_x.SQL", `${KOPF}ALTER TABLE t DROP COLUMN x;\n`));
  assert.equal(gross.status, ROT);
  assert.match(gross.ausgabe, /ban-drop-column/);
  const text = mitNeuen(context, migration("0010_x.sql.txt", SAUBER));
  assert.equal(text.status, ROT);
  assert.match(text.ausgabe, /0010_x\.sql\.txt/);
});

const FREIGEGEBENER_NAME = "0049_alte_sprachspalten_loeschen.sql";
const ERLAUBTE_ZEILE = "-- squawk-ignore ban-drop-column\n";
const SETTINGS_LOESCHEN = "ALTER TABLE settings DROP COLUMN IF EXISTS language;\n";
const UEBRIGE_LOESCHEN = [
  "ALTER TABLE number DROP COLUMN IF EXISTS language;\n",
  "ALTER TABLE tenant DROP COLUMN IF EXISTS default_language;\n",
].map((anweisung) => `${ERLAUBTE_ZEILE}${anweisung}`).join("");
const FREIGEGEBEN = `${KOPF}\n${ERLAUBTE_ZEILE}${SETTINGS_LOESCHEN}${UEBRIGE_LOESCHEN}`;
const FREMDE_SPALTE_LOESCHEN = "ALTER TABLE call DROP COLUMN IF EXISTS language;\n";

function mitErsterAusnahme(ausnahme) {
  return `${KOPF}\n${ausnahme}${UEBRIGE_LOESCHEN}`;
}

function brauchtFreigabe(ergebnis, fall) {
  assert.equal(ergebnis.status, ROT, `${fall}: ${ergebnis.ausgabe}`);
  assert.match(ergebnis.ausgabe, /squawk-ignore .*Freigabe von Antonio/, fall);
}

test("Das freigegebene Löschen der drei Sprachspalten ist grün, gleich mit welcher Nummer", (context) => {
  for (const name of [FREIGEGEBENER_NAME, "0051_alte_sprachspalten_loeschen.sql"]) {
    const ergebnis = mitNeuen(context, migration(name, FREIGEGEBEN));
    assert.equal(ergebnis.status, 0, `${name} löscht nur die drei freigegebenen Sprachspalten und muss grün sein: ${ergebnis.ausgabe}`);
  }
});

test("Die Sprachspalten-Migration bleibt ohne eigene squawk-ignore-Zeile je Anweisung rot", (context) => {
  const faelle = [
    ["keine squawk-ignore-Zeile", FREIGEGEBEN.replaceAll(ERLAUBTE_ZEILE, "")],
    ["vierte Anweisung ohne eigene Zeile", `${FREIGEGEBEN}${FREMDE_SPALTE_LOESCHEN}`],
  ];
  for (const [fall, sql] of faelle) {
    const ergebnis = mitNeuen(context, migration(FREIGEGEBENER_NAME, sql));
    assert.equal(ergebnis.status, ROT, fall);
    assert.match(ergebnis.ausgabe, /ban-drop-column/, fall);
  }
});

const ZU_BREITE_AUSNAHMEN = [
  ["andere Anweisung", `${ERLAUBTE_ZEILE}${FREMDE_SPALTE_LOESCHEN}`],
  ["zweite Anweisung auf derselben Zeile", `${ERLAUBTE_ZEILE}${SETTINGS_LOESCHEN.trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
  ["Anweisung löscht auf der nächsten Zeile weiter", `${ERLAUBTE_ZEILE}${SETTINGS_LOESCHEN.replace(";", "")}, DROP COLUMN agent_name;\n`],
  ["Leerzeile dazwischen", `${ERLAUBTE_ZEILE}\n${SETTINGS_LOESCHEN}`],
  ["Kommentar dazwischen", `${ERLAUBTE_ZEILE}-- Sprache\n${SETTINGS_LOESCHEN}`],
  ["andere Regel", `-- squawk-ignore ban-drop-table\n${SETTINGS_LOESCHEN}`],
  ["weitere Regel", `-- squawk-ignore ban-drop-column, ban-drop-table\n${SETTINGS_LOESCHEN}`],
  ["keine Regel", `-- squawk-ignore\n${SETTINGS_LOESCHEN}`],
  ["ganze Datei", `-- squawk-ignore-file\n${SETTINGS_LOESCHEN}`],
  ["Großschreibung", `-- SQUAWK-IGNORE ban-drop-column\n${SETTINGS_LOESCHEN}`],
  ["Block-Kommentar", `/* squawk-ignore ban-drop-column */\n${SETTINGS_LOESCHEN}`],
];

test("Eine breitere Ausnahme in der Sprachspalten-Migration braucht die Freigabe", (context) => {
  for (const [fall, ausnahme] of ZU_BREITE_AUSNAHMEN) {
    brauchtFreigabe(mitNeuen(context, migration(FREIGEGEBENER_NAME, mitErsterAusnahme(ausnahme))), fall);
  }
});

test("Das Löschen der Sprachspalten unter anderem Namen oder im Unterordner braucht die Freigabe", (context) => {
  const namen = [
    "0049_x.sql",
    "0049_x_alte_sprachspalten_loeschen.sql",
    "049_alte_sprachspalten_loeschen.sql",
    `alt/${FREIGEGEBENER_NAME}`,
  ];
  for (const name of namen) brauchtFreigabe(mitNeuen(context, migration(name, FREIGEGEBEN)), name);
});

test("Zwei Migrationen mit dem freigegebenen Namensende brauchen die Freigabe, auch wenn nur eine neu ist", (context) => {
  const zweite = migration("0051_alte_sprachspalten_loeschen.sql", FREIGEGEBEN);
  const beideNeu = mitNeuen(context, { ...migration(FREIGEGEBENER_NAME, FREIGEGEBEN), ...zweite });
  brauchtFreigabe(beideNeu, "beide neu");
  const basisDateien = { ...BASIS_DATEIEN, ...migration(FREIGEGEBENER_NAME, FREIGEGEBEN) };
  brauchtFreigabe(mitNeuen(context, zweite, basisDateien), "eine schon in der Basis");
});

const ABRECHNUNG_ENDE = "_alte_abrechnungsspalten_loeschen.sql";
const ABRECHNUNG_NAME = `20261224150000${ABRECHNUNG_ENDE}`;
const ANDERER_ZEITPUNKT = "20270101000000";
const ABRECHNUNGSSPALTEN = [
  "tenant.stripe_activation_pending",
  "tenant.stripe_billing_hold",
  "tenant.stripe_billing_hold_due_at",
  "tenant.stripe_period_credit_revoked",
  "tenant.workos_delete_pending",
  "tenant.stripe_number_setup_fee_exempt",
  "usage.budget_period_key",
  "usage.budget_period_baseline_cents",
  "usage.cost_correction_micro_cents_rem",
  "usage_event.meter_schluessel",
  "usage_event.meter_vorgemerkt_am",
  "call.estimated_cost_spend_month_key",
  "call.estimated_cost_period_key",
  "call.frist_reserve_at",
  "call.frist_reserve_lease_bis",
  "call.frist_reserve_versuche",
  "number.payment_intent_id",
];

function spalteLoeschen(name) {
  const [tabelle, spalte] = name.split(".");
  return `${ERLAUBTE_ZEILE}ALTER TABLE ${tabelle} DROP COLUMN IF EXISTS ${spalte};\n`;
}

const ABRECHNUNG_FREIGEGEBEN = `${KOPF}\n${ABRECHNUNGSSPALTEN.map(spalteLoeschen).join("")}`;

test("Das freigegebene Löschen der alten Abrechnungsspalten ist grün, gleich mit welchem Zeitpunkt", (context) => {
  for (const name of [ABRECHNUNG_NAME, `${ANDERER_ZEITPUNKT}${ABRECHNUNG_ENDE}`]) {
    const ergebnis = mitNeuen(context, migration(name, ABRECHNUNG_FREIGEGEBEN));
    assert.equal(ergebnis.status, 0, `${name} löscht nur die freigegebenen Abrechnungsspalten und muss grün sein: ${ergebnis.ausgabe}`);
  }
});

const NICHT_FREIGEGEBEN = [
  ["Abo-Zustand", spalteLoeschen("tenant.abo_zustand")],
  ["Nachweis zum Widerruf", spalteLoeschen("tenant.widerruf_beginn_at")],
  ["Frist, die ein Trigger liest", spalteLoeschen("call.frist_geld_at")],
  ["freigegebene Spalte in einer anderen Tabelle", spalteLoeschen("call.payment_intent_id")],
  ["Sprachspalte aus der anderen Freigabe", `${ERLAUBTE_ZEILE}${SETTINGS_LOESCHEN}`],
  ["Tabelle", "-- squawk-ignore ban-drop-table\nDROP TABLE IF EXISTS tenant;\n"],
  ["zweite Anweisung auf derselben Zeile", `${spalteLoeschen("number.payment_intent_id").trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
  ["ganze Datei", `-- squawk-ignore-file\n${FREMDE_SPALTE_LOESCHEN}`],
];

test("Jede weitere Löschung in der Migration der Abrechnungsspalten braucht die Freigabe", (context) => {
  for (const [fall, zusatz] of NICHT_FREIGEGEBEN) {
    brauchtFreigabe(mitNeuen(context, migration(ABRECHNUNG_NAME, `${ABRECHNUNG_FREIGEGEBEN}${zusatz}`)), fall);
  }
});

test("Das Löschen der Abrechnungsspalten in einer anderen Datei braucht die Freigabe", (context) => {
  const namen = [
    `${ANDERER_ZEITPUNKT}_x.sql`,
    `${ANDERER_ZEITPUNKT}_x${ABRECHNUNG_ENDE}`,
    FREIGEGEBENER_NAME,
    `alt/${ABRECHNUNG_NAME}`,
  ];
  for (const name of namen) brauchtFreigabe(mitNeuen(context, migration(name, ABRECHNUNG_FREIGEGEBEN)), name);
  const zweite = migration(`${ANDERER_ZEITPUNKT}${ABRECHNUNG_ENDE}`, ABRECHNUNG_FREIGEGEBEN);
  const basisDateien = { ...BASIS_DATEIEN, ...migration(ABRECHNUNG_NAME, ABRECHNUNG_FREIGEGEBEN) };
  brauchtFreigabe(mitNeuen(context, zweite, basisDateien), "zweite Migration mit demselben Namensende");
});

const TABELLEN_ENDE = "_alte_abrechnungstabellen_loeschen.sql";
const TABELLEN_NAME = `20261224170000${TABELLEN_ENDE}`;
const tabelleLoeschen = (tabelle) => `-- squawk-ignore ban-drop-table\nDROP TABLE IF EXISTS ${tabelle};\n`;
const TABELLEN_FREIGEGEBEN = `${KOPF}\n${["tenant_budget", "budget_reservierung", "cost_cross_check"].map(tabelleLoeschen).join("")}`;

test("Das freigegebene Löschen der drei alten Abrechnungstabellen ist grün, gleich mit welchem Zeitpunkt", (context) => {
  for (const name of [TABELLEN_NAME, `${ANDERER_ZEITPUNKT}${TABELLEN_ENDE}`]) {
    const ergebnis = mitNeuen(context, migration(name, TABELLEN_FREIGEGEBEN));
    assert.equal(ergebnis.status, 0, `${name} löscht nur die drei freigegebenen Tabellen und muss grün sein: ${ergebnis.ausgabe}`);
  }
});

const NICHT_FREIGEGEBENE_TABELLEN = [
  ["andere Tabelle", tabelleLoeschen("usage_event")],
  ["abhängige Objekte mitlöschen", tabelleLoeschen("tenant_budget CASCADE")],
  ["zweite Tabelle in derselben Anweisung", tabelleLoeschen("tenant_budget, usage_event")],
  ["zweite Anweisung auf derselben Zeile", `${tabelleLoeschen("tenant_budget").trimEnd()} DROP TABLE IF EXISTS usage_event;\n`],
  ["Spalte aus der anderen Freigabe", spalteLoeschen("number.payment_intent_id")],
  ["Regel für Spalten über einer Tabelle", `${ERLAUBTE_ZEILE}DROP TABLE IF EXISTS tenant_budget;\n`],
  ["ganze Datei", "-- squawk-ignore-file\nDROP TABLE IF EXISTS usage_event;\n"],
];

test("Jede weitere Löschung in der Migration der Abrechnungstabellen braucht die Freigabe", (context) => {
  for (const [fall, zusatz] of NICHT_FREIGEGEBENE_TABELLEN) {
    brauchtFreigabe(mitNeuen(context, migration(TABELLEN_NAME, `${TABELLEN_FREIGEGEBEN}${zusatz}`)), fall);
  }
});

test("Das Löschen der Abrechnungstabellen in einer anderen Datei braucht die Freigabe", (context) => {
  const namen = [`${ANDERER_ZEITPUNKT}_x.sql`, `${ANDERER_ZEITPUNKT}_x${TABELLEN_ENDE}`, ABRECHNUNG_NAME, `alt/${TABELLEN_NAME}`];
  for (const name of namen) brauchtFreigabe(mitNeuen(context, migration(name, TABELLEN_FREIGEGEBEN)), name);
});

const SCHEMA_ENDE = "_kennzahlen_schema_und_rolle_entfallen.sql";
const SCHEMA_NAME = `20261229172058${SCHEMA_ENDE}`;
const SCHEMA_ZEILE = "-- squawk-ignore ban-drop-schema\n";
const SCHEMA_LOESCHEN = "DROP SCHEMA IF EXISTS kennzahlen CASCADE;\n";
const SCHEMA_FREIGEGEBEN = `${KOPF}\n${SCHEMA_ZEILE}${SCHEMA_LOESCHEN}`;

test("Das freigegebene Löschen des Schemas kennzahlen ist grün, gleich mit welchem Zeitpunkt", (context) => {
  for (const name of [SCHEMA_NAME, `${ANDERER_ZEITPUNKT}${SCHEMA_ENDE}`]) {
    const ergebnis = mitNeuen(context, migration(name, SCHEMA_FREIGEGEBEN));
    assert.equal(ergebnis.status, 0, `${name} löscht nur das freigegebene Schema und muss grün sein: ${ergebnis.ausgabe}`);
  }
});

test("Ein weiteres Schema ohne eigene squawk-ignore-Zeile bleibt in der Kennzahlen-Migration rot", (context) => {
  const ergebnis = mitNeuen(context, migration(SCHEMA_NAME, `${SCHEMA_FREIGEGEBEN}DROP SCHEMA IF EXISTS public CASCADE;\n`));
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /ban-drop-schema/);
});

const NICHT_FREIGEGEBENE_SCHEMAS = [
  ["anderes Schema", `${SCHEMA_ZEILE}DROP SCHEMA IF EXISTS public CASCADE;\n`],
  ["zweites Schema in derselben Anweisung", `${SCHEMA_ZEILE}DROP SCHEMA IF EXISTS kennzahlen, public CASCADE;\n`],
  ["zweite Anweisung auf derselben Zeile", `${SCHEMA_ZEILE}${SCHEMA_LOESCHEN.trimEnd()} DROP SCHEMA IF EXISTS public CASCADE;\n`],
  ["Tabelle mit der Regel für Schemas", `${SCHEMA_ZEILE}DROP TABLE IF EXISTS tenant;\n`],
  ["Tabelle aus der anderen Freigabe", tabelleLoeschen("tenant_budget")],
  ["andere Regel", `-- squawk-ignore ban-drop-table\n${SCHEMA_LOESCHEN}`],
  ["weitere Regel", `-- squawk-ignore ban-drop-schema, ban-drop-table\n${SCHEMA_LOESCHEN}`],
  ["keine Regel", `-- squawk-ignore\n${SCHEMA_LOESCHEN}`],
  ["ganze Datei", `-- squawk-ignore-file\n${SCHEMA_LOESCHEN}`],
];

test("Jede breitere Ausnahme in der Kennzahlen-Migration braucht die Freigabe", (context) => {
  for (const [fall, zusatz] of NICHT_FREIGEGEBENE_SCHEMAS) {
    brauchtFreigabe(mitNeuen(context, migration(SCHEMA_NAME, `${SCHEMA_FREIGEGEBEN}${zusatz}`)), fall);
  }
});

test("Das Löschen des Schemas kennzahlen in einer anderen Datei braucht die Freigabe", (context) => {
  const namen = [`${ANDERER_ZEITPUNKT}_x.sql`, `${ANDERER_ZEITPUNKT}_x${SCHEMA_ENDE}`, `0049${SCHEMA_ENDE}`, TABELLEN_NAME, `alt/${SCHEMA_NAME}`];
  for (const name of namen) brauchtFreigabe(mitNeuen(context, migration(name, SCHEMA_FREIGEGEBEN)), name);
  const zweite = migration(`${ANDERER_ZEITPUNKT}${SCHEMA_ENDE}`, SCHEMA_FREIGEGEBEN);
  const basisDateien = { ...BASIS_DATEIEN, ...migration(SCHEMA_NAME, SCHEMA_FREIGEGEBEN) };
  brauchtFreigabe(mitNeuen(context, zweite, basisDateien), "zweite Migration mit demselben Namensende");
});

const FRIST_ENDE = "_alte_fristspalten_loeschen.sql";
const FRIST_NAME = `20261230120000${FRIST_ENDE}`;
const FRISTSPALTEN = [
  "call.frist_hoechstdauer_at",
  "call.frist_lease_bis",
  "call.frist_versuche",
  "call.frist_geld_at",
  "call.frist_geld_lease_bis",
  "call.frist_geld_versuche",
  "call.frist_abfrage_at",
  "call.frist_abfrage_lease_bis",
  "call.frist_abfrage_versuche",
  "call.frist_uebergabe_at",
  "call.frist_uebergabe_lease_bis",
  "call.frist_uebergabe_versuche",
  "vorspann_zustand.frist_klingel_at",
  "vorspann_zustand.frist_klingel_lease_bis",
  "vorspann_zustand.frist_klingel_versuche",
  "vorspann_zustand.frist_wiedergabe_at",
  "vorspann_zustand.frist_wiedergabe_lease_bis",
  "vorspann_zustand.frist_wiedergabe_versuche",
  "vorspann_zustand.frist_el_bein_at",
  "vorspann_zustand.frist_el_bein_lease_bis",
  "vorspann_zustand.frist_el_bein_versuche",
];
const FRISTFUNKTIONEN = ["anruf_frist_spiegel", "anruf_frist_vorspann_spiegel", "anruf_frist_vorspann_uebernehmen", "anruf_frist_uebernehmen"];
const FUNKTION_ZEILE = "-- squawk-ignore ban-drop-function\n";
const funktionLoeschen = (funktion) => `${FUNKTION_ZEILE}DROP FUNCTION IF EXISTS ${funktion};\n`;
const FRIST_FREIGEGEBEN = `${KOPF}\n${FRISTFUNKTIONEN.map(funktionLoeschen).join("")}${FRISTSPALTEN.map(spalteLoeschen).join("")}`;

test("Das freigegebene Löschen der alten Fristspalten und ihrer vier Funktionen ist grün, gleich mit welchem Zeitpunkt", (context) => {
  for (const name of [FRIST_NAME, `${ANDERER_ZEITPUNKT}${FRIST_ENDE}`]) {
    const ergebnis = mitNeuen(context, migration(name, FRIST_FREIGEGEBEN));
    assert.equal(ergebnis.status, 0, `${name} löscht nur die freigegebenen Fristspalten und Funktionen und muss grün sein: ${ergebnis.ausgabe}`);
  }
});

const NICHT_FREIGEGEBENE_FRISTEN = [
  ["andere Spalte", spalteLoeschen("call.max_duration_s")],
  ["Fristspalte in der falschen Tabelle", spalteLoeschen("call.frist_klingel_at")],
  ["schon gelöschte Spalte aus der anderen Freigabe", spalteLoeschen("call.frist_reserve_at")],
  ["Funktion, die bleibt", funktionLoeschen("anruf_frist_leben")],
  ["abhängige Objekte mitlöschen", funktionLoeschen("anruf_frist_spiegel CASCADE")],
  ["zweite Funktion in derselben Anweisung", funktionLoeschen("anruf_frist_spiegel, anruf_frist_leben")],
  ["Regel für Spalten über einer Funktion", `${ERLAUBTE_ZEILE}DROP FUNCTION IF EXISTS anruf_frist_spiegel;\n`],
  ["Regel für Funktionen über einer Spalte", `${FUNKTION_ZEILE}ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_at;\n`],
  ["zweite Anweisung auf derselben Zeile", `${spalteLoeschen("call.frist_geld_at").trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
  ["ganze Datei", `-- squawk-ignore-file\n${FREMDE_SPALTE_LOESCHEN}`],
];

test("Jede weitere Löschung in der Migration der Fristspalten braucht die Freigabe", (context) => {
  for (const [fall, zusatz] of NICHT_FREIGEGEBENE_FRISTEN) {
    brauchtFreigabe(mitNeuen(context, migration(FRIST_NAME, `${FRIST_FREIGEGEBEN}${zusatz}`)), fall);
  }
});

test("Das Löschen der Fristspalten in einer anderen Datei braucht die Freigabe", (context) => {
  const namen = [`${ANDERER_ZEITPUNKT}_x.sql`, `${ANDERER_ZEITPUNKT}_x${FRIST_ENDE}`, `0049${FRIST_ENDE}`, ABRECHNUNG_NAME, `alt/${FRIST_NAME}`];
  for (const name of namen) brauchtFreigabe(mitNeuen(context, migration(name, FRIST_FREIGEGEBEN)), name);
  const zweite = migration(`${ANDERER_ZEITPUNKT}${FRIST_ENDE}`, FRIST_FREIGEGEBEN);
  const basisDateien = { ...BASIS_DATEIEN, ...migration(FRIST_NAME, FRIST_FREIGEGEBEN) };
  brauchtFreigabe(mitNeuen(context, zweite, basisDateien), "zweite Migration mit demselben Namensende");
});

const FUNKTIONEN_ENDE = "_alte_merklisten_funktionen_loeschen.sql";
const MERKLISTEN_ENDE = "_alte_merklisten_tabellen_loeschen.sql";
const TRANSKRIPTFRIST_ENDE = "_alte_transkriptfrist_loeschen.sql";
const UEBERSETZUNG_ENDE = "_alte_uebersetzungsspalte_loeschen.sql";
const FREIGABE_ZEITPUNKT = "20261230130000";
const ALTE_FUNKTIONEN = [
  "anruf_schluessel_pflegen()",
  "mandant_arbeit_anruf()",
  "mandant_arbeit_transkript_frist()",
  "mandant_arbeit_transkript_zeile()",
  "mandant_arbeit_tabelle()",
  "mandant_arbeit_melden(TEXT, TEXT, TIMESTAMPTZ)",
  "nummer_schluessel_pflegen()",
  "nummer_lebend_pflegen()",
  "nummern_lebend_gesamt()",
  "offener_auftrag_schluessel_pflegen()",
];
const ALTE_MERKLISTEN = ["mandant_arbeit", "anruf_schluessel", "nummer_schluessel", "offener_auftrag_schluessel", "konsult_platz", "nummer_lebend_zahl"];
const FUNKTIONEN_FREIGEGEBEN = `${KOPF}\n${ALTE_FUNKTIONEN.map(funktionLoeschen).join("")}`;
const MERKLISTEN_FREIGEGEBEN = `${KOPF}LOCK TABLE call IN ACCESS EXCLUSIVE MODE;\n\n${ALTE_MERKLISTEN.map(tabelleLoeschen).join("")}`;
const TRANSKRIPTFRIST_FREIGEGEBEN = `${KOPF}\n${spalteLoeschen("call.transcript_delete_by")}`;
const UEBERSETZUNG_FREIGEGEBEN = `${KOPF}\n${spalteLoeschen("zusammenfassung_uebersetzt.text")}`;

const LOESCHFREIGABEN = [
  {
    was: "der zehn Funktionen der alten Merklisten",
    ende: FUNKTIONEN_ENDE,
    freigegeben: FUNKTIONEN_FREIGEGEBEN,
    andereDatei: MERKLISTEN_ENDE,
    nichtFreigegeben: [
      ["andere Funktion", funktionLoeschen("anruf_frist_lesbar(TEXT, TIMESTAMPTZ)")],
      ["abhängige Objekte mitlöschen", funktionLoeschen("mandant_arbeit_anruf() CASCADE")],
      ["Tabelle aus der anderen Freigabe", tabelleLoeschen("mandant_arbeit")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
  },
  {
    was: "der sechs alten Merklisten",
    ende: MERKLISTEN_ENDE,
    freigegeben: MERKLISTEN_FREIGEGEBEN,
    andereDatei: FUNKTIONEN_ENDE,
    nichtFreigegeben: [
      ["andere Tabelle", tabelleLoeschen("anruf_frist")],
      ["abhängige Objekte mitlöschen", tabelleLoeschen("anruf_schluessel CASCADE")],
      ["Funktion aus der anderen Freigabe", funktionLoeschen("mandant_arbeit_anruf()")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
  },
  {
    was: "der gespeicherten Transkriptfrist",
    ende: TRANSKRIPTFRIST_ENDE,
    freigegeben: TRANSKRIPTFRIST_FREIGEGEBEN,
    andereDatei: MERKLISTEN_ENDE,
    nichtFreigegeben: [
      ["andere Spalte", spalteLoeschen("call.transcript_closed_at")],
      ["abhängige Objekte mitlöschen", spalteLoeschen("call.transcript_delete_by CASCADE")],
      ["Funktion aus der anderen Freigabe", funktionLoeschen("mandant_arbeit_anruf()")],
      ["Tabelle aus der anderen Freigabe", tabelleLoeschen("mandant_arbeit")],
    ],
  },
  {
    was: "der alten Spalte der übersetzten Ergebnisse",
    ende: UEBERSETZUNG_ENDE,
    freigegeben: UEBERSETZUNG_FREIGEGEBEN,
    andereDatei: TRANSKRIPTFRIST_ENDE,
    nichtFreigegeben: [
      ["andere Spalte", spalteLoeschen("zusammenfassung_uebersetzt.texte")],
      ["abhängige Objekte mitlöschen", spalteLoeschen("zusammenfassung_uebersetzt.text CASCADE")],
      ["gleichnamige Spalte einer anderen Tabelle", spalteLoeschen("transcript_segment.text")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
  },
];

for (const { was, ende, freigegeben, andereDatei, nichtFreigegeben } of LOESCHFREIGABEN) {
  const name = `${FREIGABE_ZEITPUNKT}${ende}`;
  const spaetererName = `${ANDERER_ZEITPUNKT}${ende}`;

  test(`Das freigegebene Löschen ${was} ist grün, gleich mit welchem Zeitpunkt`, (context) => {
    for (const datei of [name, spaetererName]) {
      const ergebnis = mitNeuen(context, migration(datei, freigegeben));
      assert.equal(ergebnis.status, 0, `${datei} löscht nur Freigegebenes und muss grün sein: ${ergebnis.ausgabe}`);
    }
  });

  test(`Jede weitere Löschung in der Migration ${was} braucht die Freigabe`, (context) => {
    for (const [fall, zusatz] of nichtFreigegeben) brauchtFreigabe(mitNeuen(context, migration(name, `${freigegeben}${zusatz}`)), fall);
  });

  test(`Das Löschen ${was} in einer anderen oder zweiten Datei braucht die Freigabe`, (context) => {
    const namen = [`${FREIGABE_ZEITPUNKT}_x.sql`, `${FREIGABE_ZEITPUNKT}_x${ende}`, `${FREIGABE_ZEITPUNKT}${andereDatei}`, `alt/${name}`];
    for (const datei of namen) brauchtFreigabe(mitNeuen(context, migration(datei, freigegeben)), datei);
    const basisDateien = { ...BASIS_DATEIEN, ...migration(name, freigegeben) };
    brauchtFreigabe(mitNeuen(context, migration(spaetererName, freigegeben), basisDateien), "zweite Migration mit demselben Namensende");
  });
}
