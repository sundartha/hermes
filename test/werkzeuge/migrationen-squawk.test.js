import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ausschlussFreigegeben } from "../../tools/pruefen.mjs";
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

const GEFAEHRLICH = [
  ["DROP TABLE", "0010_tabelle_weg.sql", `${KOPF}DROP TABLE t;\n`, "ban-drop-table"],
  ["Spaltentyp ändern", "0011_spaltentyp.sql", `${KOPF}ALTER TABLE t ALTER COLUMN x TYPE bigint;\n`, "changing-column-type"],
  ["Index ohne CONCURRENTLY", "0012_index.sql", `${KOPF}CREATE INDEX t_x ON t (x);\n`, "require-concurrent-index-creation"],
  ["CHECK ohne NOT VALID", "0013_check.sql", `${KOPF}ALTER TABLE t ADD CONSTRAINT c CHECK (x > 0);\n`, "constraint-missing-not-valid"],
  ["NOT NULL ohne Vorgabe", "0014_pflichtfeld.sql", `${KOPF}ALTER TABLE t ADD COLUMN z int NOT NULL;\n`, "adding-required-field"],
  ["ohne lock_timeout", "0015_ohne_sperrfrist.sql", "SET LOCAL statement_timeout = '30s';\nALTER TABLE t ADD COLUMN z int;\n", "require-lock-timeout"],
  ["ohne statement_timeout", "0016_ohne_frist.sql", "SET LOCAL lock_timeout = '2s';\nALTER TABLE t ADD COLUMN z int;\n", "require-statement-timeout"],
  ["CREATE INDEX CONCURRENTLY in Transaktion", "0017_index_in_transaktion.sql", `${KOPF}CREATE INDEX CONCURRENTLY t_x ON t (x);\n`, "ban-concurrent-index-creation-in-transaction"],
];

test("Gefährliche Migrationen sind rot, und jede Datei wird mit ihrer eigenen Regel genannt", (context) => {
  const ergebnis = mitNeuen(context, Object.assign({}, ...GEFAEHRLICH.map(([, datei, sql]) => migration(datei, sql))));
  assert.equal(ergebnis.status, ROT);
  const zeilen = ergebnis.ausgabe.split("\n");
  const nichtGenannt = GEFAEHRLICH.filter(([, datei, , regel]) => !zeilen.some((zeile) => zeile.includes(datei) && zeile.includes(regel)));
  assert.deepEqual(nichtGenannt.map(([fall]) => fall), [], ergebnis.ausgabe);
});

test("Squawk-rote Altlast im Stand und der Basis zählt nicht, nur die geänderten Dateien", (context) => {
  const basisDateien = migration("0005_altlast.sql", ALTLAST);
  const ergebnis = mitNeuen(context, migration("0010_x.sql", SAUBER), basisDateien);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Jede Schreibweise von squawk-ignore in einer neuen Migration ist ein Befund und braucht die Freigabe", (context) => {
  const dateien = {
    "0010_regel.sql": `${KOPF}-- squawk-ignore ban-drop-column\nALTER TABLE t DROP COLUMN x;\n`,
    "0011_ganze_datei.sql": `${KOPF}-- squawk-ignore-file\nALTER TABLE t DROP COLUMN x;\n`,
    "0012_grossgeschrieben.sql": `${KOPF}-- SQUAWK-IGNORE ban-drop-column\nALTER TABLE t DROP COLUMN x;\n`,
    "0013_blockkommentar.sql": `${KOPF}/* squawk-ignore */\nALTER TABLE t ADD COLUMN z int;\n`,
  };
  const ergebnis = mitNeuen(context, Object.assign({}, ...Object.entries(dateien).map(([name, sql]) => migration(name, sql))));
  assert.equal(ergebnis.status, ROT);
  const befunde = ergebnis.ausgabe.split("\n").filter((zeile) => /squawk-ignore .*Freigabe von Antonio/.test(zeile));
  assert.deepEqual(befunde.map((zeile) => /([^/]+\.sql):/.exec(zeile)?.[1]).toSorted(), Object.keys(dateien));
});

test("Ohne geänderte Migration ist der Schritt grün, auch wenn im Ordner Nummern fehlen und Zeitpunkte daneben stehen", (context) => {
  const repo = probeRepository(context, { ...BASIS_DATEIEN, ...migration("0003_u.sql", SAUBER), ...migration("20261222120000_v.sql", SAUBER) });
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

const VIERSTELLIG = "0049";
const ZEITPUNKT = "20261224150000";
const ANDERER_ZEITPUNKT = "20270101000000";
const UNBETEILIGT = "0001_t.sql";
const SPRACHE_ENDE = "_alte_sprachspalten_loeschen.sql";
const ABRECHNUNG_ENDE = "_alte_abrechnungsspalten_loeschen.sql";
const TABELLEN_ENDE = "_alte_abrechnungstabellen_loeschen.sql";
const SCHEMA_ENDE = "_kennzahlen_schema_und_rolle_entfallen.sql";
const FRIST_ENDE = "_alte_fristspalten_loeschen.sql";
const FUNKTIONEN_ENDE = "_alte_merklisten_funktionen_loeschen.sql";
const MERKLISTEN_ENDE = "_alte_merklisten_tabellen_loeschen.sql";
const TRANSKRIPTFRIST_ENDE = "_alte_transkriptfrist_loeschen.sql";
const UEBERSETZUNG_ENDE = "_alte_uebersetzungsspalte_loeschen.sql";

const SPALTE_ZEILE = "-- squawk-ignore ban-drop-column\n";
const TABELLE_ZEILE = "-- squawk-ignore ban-drop-table\n";
const SCHEMA_ZEILE = "-- squawk-ignore ban-drop-schema\n";
const FUNKTION_ZEILE = "-- squawk-ignore ban-drop-function\n";
const SPRACHE_LOESCHEN = "ALTER TABLE settings DROP COLUMN IF EXISTS language;\n";
const FREMDE_SPALTE_LOESCHEN = "ALTER TABLE call DROP COLUMN IF EXISTS language;\n";
const SCHEMA_LOESCHEN = "DROP SCHEMA IF EXISTS kennzahlen CASCADE;\n";

function spalteLoeschen(name) {
  const [tabelle, spalte] = name.split(".");
  return `${SPALTE_ZEILE}ALTER TABLE ${tabelle} DROP COLUMN IF EXISTS ${spalte};\n`;
}
const tabelleLoeschen = (tabelle) => `${TABELLE_ZEILE}DROP TABLE IF EXISTS ${tabelle};\n`;
const funktionLoeschen = (funktion) => `${FUNKTION_ZEILE}DROP FUNCTION IF EXISTS ${funktion};\n`;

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

const LOESCHFREIGABEN = [
  {
    was: "der drei alten Sprachspalten",
    ende: SPRACHE_ENDE,
    nummer: VIERSTELLIG,
    freigegeben: ["settings.language", "number.language", "tenant.default_language"].map(spalteLoeschen).join(""),
    nichtFreigegeben: [
      ["andere Anweisung", `${SPALTE_ZEILE}${FREMDE_SPALTE_LOESCHEN}`],
      ["zweite Anweisung auf derselben Zeile", `${SPALTE_ZEILE}${SPRACHE_LOESCHEN.trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
      ["Anweisung löscht auf der nächsten Zeile weiter", `${SPALTE_ZEILE}${SPRACHE_LOESCHEN.replace(";", "")}, DROP COLUMN agent_name;\n`],
      ["Leerzeile dazwischen", `${SPALTE_ZEILE}\n${SPRACHE_LOESCHEN}`],
      ["Kommentar dazwischen", `${SPALTE_ZEILE}-- Sprache\n${SPRACHE_LOESCHEN}`],
      ["andere Regel", `-- squawk-ignore ban-drop-table\n${SPRACHE_LOESCHEN}`],
      ["weitere Regel", `-- squawk-ignore ban-drop-column, ban-drop-table\n${SPRACHE_LOESCHEN}`],
      ["keine Regel", `-- squawk-ignore\n${SPRACHE_LOESCHEN}`],
      ["ganze Datei", `-- squawk-ignore-file\n${SPRACHE_LOESCHEN}`],
      ["Großschreibung", `-- SQUAWK-IGNORE ban-drop-column\n${SPRACHE_LOESCHEN}`],
      ["Block-Kommentar", `/* squawk-ignore ban-drop-column */\n${SPRACHE_LOESCHEN}`],
    ],
    andereDatei: ABRECHNUNG_ENDE,
  },
  {
    was: "der alten Abrechnungsspalten",
    ende: ABRECHNUNG_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: ABRECHNUNGSSPALTEN.map(spalteLoeschen).join(""),
    nichtFreigegeben: [
      ["Abo-Zustand", spalteLoeschen("tenant.abo_zustand")],
      ["Nachweis zum Widerruf", spalteLoeschen("tenant.widerruf_beginn_at")],
      ["Frist, die ein Trigger liest", spalteLoeschen("call.frist_geld_at")],
      ["freigegebene Spalte in einer anderen Tabelle", spalteLoeschen("call.payment_intent_id")],
      ["Sprachspalte aus der anderen Freigabe", `${SPALTE_ZEILE}${SPRACHE_LOESCHEN}`],
      ["Tabelle", "-- squawk-ignore ban-drop-table\nDROP TABLE IF EXISTS tenant;\n"],
      ["zweite Anweisung auf derselben Zeile", `${spalteLoeschen("number.payment_intent_id").trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
      ["ganze Datei", `-- squawk-ignore-file\n${FREMDE_SPALTE_LOESCHEN}`],
    ],
    andereDatei: SPRACHE_ENDE,
  },
  {
    was: "der drei alten Abrechnungstabellen",
    ende: TABELLEN_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: ["tenant_budget", "budget_reservierung", "cost_cross_check"].map(tabelleLoeschen).join(""),
    nichtFreigegeben: [
      ["andere Tabelle", tabelleLoeschen("usage_event")],
      ["abhängige Objekte mitlöschen", tabelleLoeschen("tenant_budget CASCADE")],
      ["zweite Tabelle in derselben Anweisung", tabelleLoeschen("tenant_budget, usage_event")],
      ["zweite Anweisung auf derselben Zeile", `${tabelleLoeschen("tenant_budget").trimEnd()} DROP TABLE IF EXISTS usage_event;\n`],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("number.payment_intent_id")],
      ["Regel für Spalten über einer Tabelle", `${SPALTE_ZEILE}DROP TABLE IF EXISTS tenant_budget;\n`],
      ["ganze Datei", "-- squawk-ignore-file\nDROP TABLE IF EXISTS usage_event;\n"],
    ],
    andereDatei: ABRECHNUNG_ENDE,
  },
  {
    was: "des Schemas kennzahlen",
    ende: SCHEMA_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: `${SCHEMA_ZEILE}${SCHEMA_LOESCHEN}`,
    nichtFreigegeben: [
      ["anderes Schema", `${SCHEMA_ZEILE}DROP SCHEMA IF EXISTS public CASCADE;\n`],
      ["zweites Schema in derselben Anweisung", `${SCHEMA_ZEILE}DROP SCHEMA IF EXISTS kennzahlen, public CASCADE;\n`],
      ["zweite Anweisung auf derselben Zeile", `${SCHEMA_ZEILE}${SCHEMA_LOESCHEN.trimEnd()} DROP SCHEMA IF EXISTS public CASCADE;\n`],
      ["Tabelle mit der Regel für Schemas", `${SCHEMA_ZEILE}DROP TABLE IF EXISTS tenant;\n`],
      ["Tabelle aus der anderen Freigabe", tabelleLoeschen("tenant_budget")],
      ["andere Regel", `-- squawk-ignore ban-drop-table\n${SCHEMA_LOESCHEN}`],
      ["weitere Regel", `-- squawk-ignore ban-drop-schema, ban-drop-table\n${SCHEMA_LOESCHEN}`],
      ["keine Regel", `-- squawk-ignore\n${SCHEMA_LOESCHEN}`],
      ["ganze Datei", `-- squawk-ignore-file\n${SCHEMA_LOESCHEN}`],
    ],
    andereDatei: TABELLEN_ENDE,
  },
  {
    was: "der alten Fristspalten und ihrer vier Funktionen",
    ende: FRIST_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: `${FRISTFUNKTIONEN.map(funktionLoeschen).join("")}${FRISTSPALTEN.map(spalteLoeschen).join("")}`,
    nichtFreigegeben: [
      ["andere Spalte", spalteLoeschen("call.max_duration_s")],
      ["Fristspalte in der falschen Tabelle", spalteLoeschen("call.frist_klingel_at")],
      ["schon gelöschte Spalte aus der anderen Freigabe", spalteLoeschen("call.frist_reserve_at")],
      ["Funktion, die bleibt", funktionLoeschen("anruf_frist_leben")],
      ["abhängige Objekte mitlöschen", funktionLoeschen("anruf_frist_spiegel CASCADE")],
      ["zweite Funktion in derselben Anweisung", funktionLoeschen("anruf_frist_spiegel, anruf_frist_leben")],
      ["Regel für Spalten über einer Funktion", `${SPALTE_ZEILE}DROP FUNCTION IF EXISTS anruf_frist_spiegel;\n`],
      ["Regel für Funktionen über einer Spalte", `${FUNKTION_ZEILE}ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_at;\n`],
      ["zweite Anweisung auf derselben Zeile", `${spalteLoeschen("call.frist_geld_at").trimEnd()} ${FREMDE_SPALTE_LOESCHEN}`],
      ["ganze Datei", `-- squawk-ignore-file\n${FREMDE_SPALTE_LOESCHEN}`],
    ],
    andereDatei: ABRECHNUNG_ENDE,
  },
  {
    was: "der zehn Funktionen der alten Merklisten",
    ende: FUNKTIONEN_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: ALTE_FUNKTIONEN.map(funktionLoeschen).join(""),
    nichtFreigegeben: [
      ["andere Funktion", funktionLoeschen("anruf_frist_lesbar(TEXT, TIMESTAMPTZ)")],
      ["abhängige Objekte mitlöschen", funktionLoeschen("mandant_arbeit_anruf() CASCADE")],
      ["Tabelle aus der anderen Freigabe", tabelleLoeschen("mandant_arbeit")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
    andereDatei: MERKLISTEN_ENDE,
  },
  {
    was: "der sechs alten Merklisten",
    ende: MERKLISTEN_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: `LOCK TABLE call IN ACCESS EXCLUSIVE MODE;\n\n${ALTE_MERKLISTEN.map(tabelleLoeschen).join("")}`,
    nichtFreigegeben: [
      ["andere Tabelle", tabelleLoeschen("anruf_frist")],
      ["abhängige Objekte mitlöschen", tabelleLoeschen("anruf_schluessel CASCADE")],
      ["Funktion aus der anderen Freigabe", funktionLoeschen("mandant_arbeit_anruf()")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
    andereDatei: FUNKTIONEN_ENDE,
  },
  {
    was: "der gespeicherten Transkriptfrist",
    ende: TRANSKRIPTFRIST_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: spalteLoeschen("call.transcript_delete_by"),
    nichtFreigegeben: [
      ["andere Spalte", spalteLoeschen("call.transcript_closed_at")],
      ["abhängige Objekte mitlöschen", spalteLoeschen("call.transcript_delete_by CASCADE")],
      ["Funktion aus der anderen Freigabe", funktionLoeschen("mandant_arbeit_anruf()")],
      ["Tabelle aus der anderen Freigabe", tabelleLoeschen("mandant_arbeit")],
    ],
    andereDatei: MERKLISTEN_ENDE,
  },
  {
    was: "der alten Spalte der übersetzten Ergebnisse",
    ende: UEBERSETZUNG_ENDE,
    nummer: ZEITPUNKT,
    freigegeben: spalteLoeschen("zusammenfassung_uebersetzt.text"),
    nichtFreigegeben: [
      ["andere Spalte", spalteLoeschen("zusammenfassung_uebersetzt.texte")],
      ["abhängige Objekte mitlöschen", spalteLoeschen("zusammenfassung_uebersetzt.text CASCADE")],
      ["gleichnamige Spalte einer anderen Tabelle", spalteLoeschen("transcript_segment.text")],
      ["Spalte aus der anderen Freigabe", spalteLoeschen("call.transcript_delete_by")],
    ],
    andereDatei: TRANSKRIPTFRIST_ENDE,
  },
];

const freigegeben = (name, sql, namenImOrdner = [UNBETEILIGT, name]) => ausschlussFreigegeben(`${ORDNER}/${name}`, `${KOPF}\n${sql}`, namenImOrdner);

for (const { was, ende, nummer, freigegeben: sql, nichtFreigegeben, andereDatei } of LOESCHFREIGABEN) {
  const name = `${nummer}${ende}`;
  const spaetereNummer = nummer === VIERSTELLIG ? "0051" : ANDERER_ZEITPUNKT;
  const spaetererName = `${spaetereNummer}${ende}`;

  for (const datei of [name, spaetererName]) {
    test(`Das Löschen ${was} ist in ${datei} freigegeben`, () => {
      assert.equal(freigegeben(datei, sql), true);
    });
  }

  for (const [fall, zusatz] of nichtFreigegeben) {
    test(`Das Löschen ${was} ist mit einer weiteren Ausnahme nicht freigegeben: ${fall}`, () => {
      assert.equal(freigegeben(name, `${sql}${zusatz}`), false);
    });
  }

  for (const [fall, datei] of [
    ["mit anderem Namen", `${nummer}_x.sql`],
    ["mit Zusatz vor dem Namensende", `${nummer}_x${ende}`],
    ["mit einer Ziffer zu wenig", `${nummer.slice(1)}${ende}`],
    ["mit einem Buchstaben in der Nummer", `x${nummer.slice(1)}${ende}`],
    ["mit der falschen Art Nummer", `${nummer === VIERSTELLIG ? ZEITPUNKT : VIERSTELLIG}${ende}`],
    ["mit dem Namen einer anderen Freigabe", `${nummer}${andereDatei}`],
  ]) {
    test(`Das Löschen ${was} ist in einer Datei ${fall} nicht freigegeben: ${datei}`, () => {
      assert.equal(freigegeben(datei, sql), false);
    });
  }

  test(`Das Löschen ${was} ist im Unterordner nicht freigegeben, auch wenn die Datei oben daneben liegt`, () => {
    assert.equal(freigegeben(`alt/${name}`, sql, [UNBETEILIGT]), false);
    assert.equal(freigegeben(`alt/${name}`, sql, [UNBETEILIGT, name]), false);
  });

  test(`Das Löschen ${was} ist nicht freigegeben, wenn zwei Dateien so heißen`, () => {
    assert.equal(freigegeben(spaetererName, sql, [UNBETEILIGT, name, spaetererName]), false);
  });
}

const alleFreigegebenen = (zusatz = {}) =>
  Object.assign({}, ...LOESCHFREIGABEN.map(({ ende, nummer, freigegeben: sql }) => migration(`${nummer}${ende}`, `${KOPF}\n${sql}${zusatz[ende] ?? ""}`)));

test("Die freigegebenen Löschmigrationen sind grün", (context) => {
  const ergebnis = mitNeuen(context, alleFreigegebenen());
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("Eine weitere Löschung ohne eigene squawk-ignore-Zeile bleibt auch in einer freigegebenen Migration rot", (context) => {
  const ergebnis = mitNeuen(context, alleFreigegebenen({ [SPRACHE_ENDE]: FREMDE_SPALTE_LOESCHEN, [SCHEMA_ENDE]: "DROP SCHEMA IF EXISTS public CASCADE;\n" }));
  assert.equal(ergebnis.status, ROT);
  const zeilen = ergebnis.ausgabe.split("\n");
  assert.ok(zeilen.some((zeile) => zeile.includes(SPRACHE_ENDE) && zeile.includes("ban-drop-column")), ergebnis.ausgabe);
  assert.ok(zeilen.some((zeile) => zeile.includes(SCHEMA_ENDE) && zeile.includes("ban-drop-schema")), ergebnis.ausgabe);
});
