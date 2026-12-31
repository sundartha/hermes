import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { dirname, extname, join, posix, relative, resolve } from "node:path";
import process, { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { abdeckungZuordnen, ausgefuehrteStellen } from "./abdeckung-zuordnung.mjs";
import { bausteinBefunde } from "./bausteine.mjs";
import { alleKnoten, festerText } from "./eslint-rules/knoten.js";
import { fehlerEinsetzen, fehlerliste, kopieAnlegen, merkmalsText, offsetIn, originalAn } from "./mutation-fehler.mjs";
import { codePaar, datenzeile, mutantErgebnis } from "./mutation-ergebnis.mjs";
import { beendeRestlaeufe, brichLaeufeAb, neueLaeufe, starteLauf } from "./mutation-laeufe.mjs";
import { pruefeTiefe, schwerErlaubt, tiefe } from "./schwerlauf/sperre.mjs";

const REMOTES = ["hermes/master", "upstream/master", "origin/master"];
const CODE = /\.(?:[cm]?js|ts)$/;
export const TESTDATEI = /^test\/.*\.test\.[cm]?[jt]s$/;
export const SZENARIO_ORDNER = "test/anrufe/nachgestellter-anruf/";
const WEB_TESTDATEI = /^apps\/web\/test\/.*\.test\.js$/;
const SEITENABRUF = "resources/read";
const SEITENREGISTER = "src/ui/registry.ts";
const AUSGELIEFERT = /^src\/ui\//;
const GEBUENDELT = /^src\/ui\/widgets\//;
const WIDGET_RAHMEN = "test/gemeinsam/widget-im-rahmen.js";
const WIDGET_REGELN = "test/gemeinsam/widget-designregeln";
const WIDGET_QUELLEN = ["src/ui/", "src/i18n/"];
const WIDGET_TRAEGER = [".github/actions/chromium/", ".github/actions/ffmpeg/", ".github/workflows/ci.yml", "tools/pruefen.mjs", "test/testbaenke-run.mjs"];
const BROWSERSUCHE = /findChrome|CHROME_BIN/;
const LOKALE_SCHRITTE = ["lint", "bestaende", "typen", "architektur", "einstellungen", "tests"];
const LOKALE_PROZESSE = "--test-concurrency=2";
const WIEDERHOLUNG_PROZESSE = "--test-concurrency=4";
const WEB_TEST_UMGEBUNG = { PUBLIC_GATEWAY_URL: "https://gateway.example" };
export const SEMGREP_REGELN = ["p/javascript", "p/expressjs"];
const SEMGREP_PUFFER = 268435456;
export const SEMGREP_AUSNAHMEN = [{
  datei: "src/ui/widgets/gemeinsam/bruecke-host.ts",
  regel: "javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration",
  zeile: 'parent.postMessage(message, "*")',
  grund: "Wortgleich aus widget-bind.js verschoben; der Host-Ursprung im Sandbox-Iframe ist unbekannt, die Nachrichten tragen nur das Protokoll der Karte; vom Inhaber freigegeben am 17.12.2026 (#8067), entfällt mit dem Umstieg auf ext-apps 2.x",
}];
export const BESTAENDE = [
  { datei: "eslint-suppressions.json" },
  { datei: "tools/bausteine.json", feld: "altlast" },
  { datei: "tools/basis/lieferkette-ausnahmen.json" },
  ...["fester-importpfad", "modulweite-sammlung", "keine-speicher-attrappe", "quelltext-als-text", "zeitglieder-bestand", "echte-wartezeiten"].map((name) => ({ datei: `tools/basis/${name}.json` })),
  { datei: "tools/basis/selbstpruefung.json", nurSchranke: true },
  ...["befunde", "uhrBestand", "uhrQuellenBestand", "uhrTestsBestand"].map((feld) => ({ datei: "tools/basis/selbstpruefung.json", feld })),
  { datei: "tools/basis/wackel-muster.json", ohneZahl: Number.POSITIVE_INFINITY },
];
const MIGRATIONEN = "src/db/migrations";
const SQUAWK_AUSSCHLUSS = "squawk-ignore";
const enthaeltAusschluss = (text) => text.toLowerCase().includes(SQUAWK_AUSSCHLUSS);
const ZIFFERN = "0123456789";
const NUMMER_STELLEN = 4;
const ZEITPUNKT_STELLEN = 14;
const SPALTE_LOESCHEN = "-- squawk-ignore ban-drop-column";
const TABELLE_LOESCHEN = "-- squawk-ignore ban-drop-table";
const SCHEMA_LOESCHEN = "-- squawk-ignore ban-drop-schema";
const FUNKTION_LOESCHEN = "-- squawk-ignore ban-drop-function";
const FREIGEGEBENE_LOESCHUNGEN = [
  {
    ende: "_alte_sprachspalten_loeschen.sql",
    stellen: NUMMER_STELLEN,
    anweisungen: new Map([
      [
        SPALTE_LOESCHEN,
        new Set([
          "ALTER TABLE settings DROP COLUMN IF EXISTS language;",
          "ALTER TABLE number DROP COLUMN IF EXISTS language;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS default_language;",
        ]),
      ],
    ]),
  },
  {
    ende: "_alte_abrechnungsspalten_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [
        SPALTE_LOESCHEN,
        new Set([
          "ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_activation_pending;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_billing_hold;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_billing_hold_due_at;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_period_credit_revoked;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS workos_delete_pending;",
          "ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_number_setup_fee_exempt;",
          "ALTER TABLE usage DROP COLUMN IF EXISTS budget_period_key;",
          "ALTER TABLE usage DROP COLUMN IF EXISTS budget_period_baseline_cents;",
          "ALTER TABLE usage DROP COLUMN IF EXISTS cost_correction_micro_cents_rem;",
          "ALTER TABLE usage_event DROP COLUMN IF EXISTS meter_schluessel;",
          "ALTER TABLE usage_event DROP COLUMN IF EXISTS meter_vorgemerkt_am;",
          "ALTER TABLE call DROP COLUMN IF EXISTS estimated_cost_spend_month_key;",
          "ALTER TABLE call DROP COLUMN IF EXISTS estimated_cost_period_key;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_at;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_lease_bis;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_versuche;",
          "ALTER TABLE number DROP COLUMN IF EXISTS payment_intent_id;",
        ]),
      ],
    ]),
  },
  {
    ende: "_alte_abrechnungstabellen_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [
        TABELLE_LOESCHEN,
        new Set([
          "DROP TABLE IF EXISTS tenant_budget;",
          "DROP TABLE IF EXISTS budget_reservierung;",
          "DROP TABLE IF EXISTS cost_cross_check;",
        ]),
      ],
    ]),
  },
  {
    ende: "_kennzahlen_schema_und_rolle_entfallen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([[SCHEMA_LOESCHEN, new Set(["DROP SCHEMA IF EXISTS kennzahlen CASCADE;"])]]),
  },
  {
    ende: "_alte_fristspalten_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [
        FUNKTION_LOESCHEN,
        new Set([
          "DROP FUNCTION IF EXISTS anruf_frist_spiegel;",
          "DROP FUNCTION IF EXISTS anruf_frist_vorspann_spiegel;",
          "DROP FUNCTION IF EXISTS anruf_frist_vorspann_uebernehmen;",
          "DROP FUNCTION IF EXISTS anruf_frist_uebernehmen;",
        ]),
      ],
      [
        SPALTE_LOESCHEN,
        new Set([
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_hoechstdauer_at;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_lease_bis;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_versuche;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_at;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_lease_bis;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_geld_versuche;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_at;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_lease_bis;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_abfrage_versuche;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_at;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_lease_bis;",
          "ALTER TABLE call DROP COLUMN IF EXISTS frist_uebergabe_versuche;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_at;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_lease_bis;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_klingel_versuche;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_at;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_lease_bis;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_wiedergabe_versuche;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_at;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_lease_bis;",
          "ALTER TABLE vorspann_zustand DROP COLUMN IF EXISTS frist_el_bein_versuche;",
        ]),
      ],
    ]),
  },
  {
    ende: "_alte_merklisten_funktionen_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [
        FUNKTION_LOESCHEN,
        new Set([
          "DROP FUNCTION IF EXISTS anruf_schluessel_pflegen();",
          "DROP FUNCTION IF EXISTS mandant_arbeit_anruf();",
          "DROP FUNCTION IF EXISTS mandant_arbeit_transkript_frist();",
          "DROP FUNCTION IF EXISTS mandant_arbeit_transkript_zeile();",
          "DROP FUNCTION IF EXISTS mandant_arbeit_tabelle();",
          "DROP FUNCTION IF EXISTS mandant_arbeit_melden(TEXT, TEXT, TIMESTAMPTZ);",
          "DROP FUNCTION IF EXISTS nummer_schluessel_pflegen();",
          "DROP FUNCTION IF EXISTS nummer_lebend_pflegen();",
          "DROP FUNCTION IF EXISTS nummern_lebend_gesamt();",
          "DROP FUNCTION IF EXISTS offener_auftrag_schluessel_pflegen();",
        ]),
      ],
    ]),
  },
  {
    ende: "_alte_merklisten_tabellen_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [
        TABELLE_LOESCHEN,
        new Set([
          "DROP TABLE IF EXISTS mandant_arbeit;",
          "DROP TABLE IF EXISTS anruf_schluessel;",
          "DROP TABLE IF EXISTS nummer_schluessel;",
          "DROP TABLE IF EXISTS offener_auftrag_schluessel;",
          "DROP TABLE IF EXISTS konsult_platz;",
          "DROP TABLE IF EXISTS nummer_lebend_zahl;",
        ]),
      ],
    ]),
  },
  {
    ende: "_alte_transkriptfrist_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([[SPALTE_LOESCHEN, new Set(["ALTER TABLE call DROP COLUMN IF EXISTS transcript_delete_by;"])]]),
  },
  {
    ende: "_alte_uebersetzungsspalte_loeschen.sql",
    stellen: ZEITPUNKT_STELLEN,
    anweisungen: new Map([
      [SPALTE_LOESCHEN, new Set(["ALTER TABLE zusammenfassung_uebersetzt DROP COLUMN IF EXISTS text;"])],
    ]),
  },
];
const SQL_KOMMENTAR = /"(?:[^"]|"")*"|'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g;
const UNSICHERES_SQL = /\$|\\|\/\*(?:(?!\*\/)[\s\S])*\/\*/;
const ZERSTOERENDE_MUSTER = [
  /\bDROP\b(?!\s+POLICY\b)/i,
  /\bDELETE\s+FROM\b/i,
  /\bTRUNCATE\b/i,
  /\bALTER\b[^;]*\bTYPE\b/i,
  /\bSET\s+NOT\s+NULL\b/i,
  /\bRENAME\b/i,
  /(?:^|;)\s*UPDATE\b/i,
];
const SQUAWK_ENDUNG = /\.sql$/i;
const OHNE_TRANSAKTION_ENDUNG = "_ohne_transaktion.sql";
const OHNE_TRANSAKTION_FORMEN = [
  /^SET lock_timeout = '([1-9]\d?|[12]\d\d|300)s';$/,
  /^SET statement_timeout = '([1-9]\d?|[12]\d\d|300)s';$/,
  /^CREATE INDEX CONCURRENTLY IF NOT EXISTS [a-z0-9_]+ ON [a-z_]+ \([a-z_][a-z0-9_]*( COLLATE "C")?( (ASC|DESC))?(, [a-z_][a-z0-9_]*( COLLATE "C")?( (ASC|DESC))?)*\)( WHERE ([a-z_0-9 ='<>.]+|[a-z_]+ \? '[a-z_]+'))?;$/,
];
const STARTFRIST_SEKUNDEN = 300;
const FRIST_ZEILE = /^SET statement_timeout = '(\d+)s';$/;
const INDEX_ZEILE = /^CREATE INDEX CONCURRENTLY/;
const ANWEISUNGEN_JE_INDEX = 2;
const ohneTransaktion = (pfad) => pfad.endsWith(OHNE_TRANSAKTION_ENDUNG);
const WERKZEUGE = dirname(dirname(fileURLToPath(import.meta.url)));
const DEPCRUISE = "node_modules/.bin/depcruise";
const ARCHITEKTUR_ORDNER = ["src", "test"];
const BAUSTEINKARTE = "tools/bausteine.json";
const EXIT_ROT = 1;
const GROSSE_AUSGABE = 268_435_456;
const ERSTE_DATEI = 3;
const JSON_EINZUG = 2;
const UMBENENNUNG = new Map([[".js", ".ts"], [".mjs", ".mts"], [".cjs", ".cts"]]);
const RELATIVE_QUELLE = /^\.{1,2}\//;
const QUELLENENDUNG = /\.[cm]?[jt]s(?=["']?$)/;
const QUELLKNOTEN = new Set(["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"]);
const POSITIONSFELDER = new Set(["range", "start", "end", "loc", "comments", "tokens"]);
const EIGENER_PFAD = new Set(["__filename", "module"]);
const GRUND_SYNTAX = "TypeScript-Syntax mit Laufzeitwirkung (enum, Parameter-Property, <T>-Assertion, namespace mit Werten) oder Laufzeitcode nicht lesbar";
const GRUND_PFAD = "Laufzeitcode liest den eigenen Dateipfad (import.meta, __filename, module)";
const GRUND_GEAENDERT = "Laufzeitcode nach Entfernen der Typen anders als vorher";
const FELDER_JE_EINTRAG = 2;
const GELOESCHT = "D";
const HINZUGEFUEGT = "A";
const MUTATION_PARALLEL = 4;
const MUTATION_PARALLEL_LOKAL = 1;
const MUTANTEN_JE_TEIL = 2;
const MUTANT_TESTS_HOECHSTENS = 300;
const MUTANT_ZEITANTEIL = 0.5;
const TEILE_HOECHSTENS = 20;
const ABDECKUNG = "MUTATION_ABDECKUNG";
const STELLEN = "MUTANTEN_STELLEN";
const VORLAGEN_FRISCH = "TESTVORLAGEN_FRISCH";
const WERKZEUG_STEUERUNG = [ABDECKUNG, STELLEN, VORLAGEN_FRISCH, "TEIL", "TEILE"];
const SEKUNDE_MS = 1000;
const MINUTE_MS = 60_000;
const SPERRDATEI = "/tmp/hermes-pruefen.lock";
const SPERRE_VERMERK = "HERMES_PRUEFEN_SPERRE";
const SPERRE_WARTEN_MIN = 30;
const SPERRE_TAKT_MS = 500;
const EXIT_SIGNAL = 128;
const LOESCHVERSUCHE = 5;
const SIGNALE = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
const FRIST_MINUTEN = 45;
const MUTATION_FRIST_MS = FRIST_MINUTEN * MINUTE_MS;
const MUTANT_FRIST_MINUTEN = 25;
const MUTANT_FRIST_MS = MUTANT_FRIST_MINUTEN * MINUTE_MS;
const MUTANT_TESTDATEI_FRIST_MINUTEN = 3;
const MUTANT_TESTDATEI_FRIST_MS = MUTANT_TESTDATEI_FRIST_MINUTEN * MINUTE_MS;
const LANGSAME_TESTDATEI_SEKUNDEN = 60;
const LANGSAME_TESTDATEI_MS = LANGSAME_TESTDATEI_SEKUNDEN * SEKUNDE_MS;
const ABDECKUNG_LAUF = /^abdeckung-\d+\.json$/;
const DAUER_TEIL = /^dauer-\d+\.json$/;
const KONTROLLLAEUFE = 2;
const BASIS_ROT_ZEILEN = 40;
const BASIS_ROT_ZEICHEN = 4000;
const MUTATION_ANZEIGE = 80;
const GETOETET = "getötet";
const AUFRUFE = new Set(["CallExpression", "OptionalCallExpression"]);
const TEXT_GRUND = "Text einer Konsolen- oder Fehlermeldung";
const PROTOKOLL_NAMEN = new Set(["console", "logger"]);
const TEXT_KNOTEN = new Set(["StringLiteral", "TemplateLiteral"]);
const TEXT_MUTIERT_UNTER = "src/i18n/";
const EINGEBAUTE_FEHLER = ["Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"];
const CODE_DATEI = /\.[cm]?[jt]sx?$/;
const KLASSE_ERBT = /\bclass\s+([\w$]+)(?:\s*<[^{]*?>)?\s+extends\s+([\w$]+)/g;
const LEERER_TEXT = /(["'`])\1/g;
const GENANNTES_JSON = /["'`]([^"'`\s]+\.json)["'`]/g;
const UMFELD_ZEILEN = 5;
const MERKMAL = /["'`]([^"'`\n]{4,})["'`]|\b([A-Za-z_$][\w$]{5,})\b/g;
const TS_ENDUNG = /(?<=\w)\.ts(?!\w)/g;
const ORDNER_UMZUG = /(?<![\w/.-])(src|test)\/[\w-]+\/([\w-]+\.\w+)(?![\w/])/g;
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NEUE_DATEI = "+++ b/";
const LEERER_LAUF = "Leerer Lauf: keine Mutanten auf geänderten Zeilen unter src/, nichts geprüft.";
const MUTATION_AUSWEG = "Rot: nicht getötete Mutanten. Die Mutation ist kein Pflicht-Check; der PR wartet nicht auf sie, nach dem Merge entsteht ein Issue nur, wenn ein Fehler bis zum Ende der ausgewählten Tests unbemerkt blieb oder die Prüfung ausfiel.";

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: GROSSE_AUSGABE }).trim();

const lauf = (befehl, args, optionen = {}) => spawnSync(befehl, args, { stdio: "inherit", ...optionen }).status === 0;

function zeileDesBefunds(befund, lies) {
  try {
    return lies(befund.path).split("\n")[befund.start.line - 1] ?? "";
  } catch {
    return "";
  }
}

export function semgrepOhneAusnahme(befunde, lies = (pfad) => readFileSync(pfad, "utf8")) {
  return befunde.filter((befund) => !SEMGREP_AUSNAHMEN.some((eintrag) => befund.path === eintrag.datei && befund.check_id === eintrag.regel && zeileDesBefunds(befund, lies).includes(eintrag.zeile)));
}

export function basisAus(argv) {
  const stelle = argv.indexOf("--basis");
  if (stelle !== -1) return argv[stelle + 1];
  const remote = REMOTES.find((ref) => spawnSync("git", ["rev-parse", "--verify", "-q", ref]).status === 0);
  if (remote === undefined) throw new Error(`Kein Master gefunden (${REMOTES.join(", ")}); --basis <sha> angeben.`);
  return git(["merge-base", "HEAD", remote]);
}

function geaendert(basis) {
  const liste = git(["diff", "--name-only", "--diff-filter=ACMR", basis]);
  return liste === "" ? [] : liste.split("\n").filter((pfad) => existsSync(pfad));
}

function geaenderteMigrationen(basis) {
  const liste = git(["diff", "-z", "--name-only", "--diff-filter=ACMR", basis, "--", MIGRATIONEN]);
  return liste === "" ? [] : liste.split("\0").filter((pfad) => pfad !== "");
}

function istFreigegebeneDatei(pfad, { ende, stellen }, namenImOrdner) {
  const namen = namenImOrdner.filter((name) => name.endsWith(ende));
  if (namen.length !== 1 || pfad !== `${MIGRATIONEN}/${namen[0]}`) return false;
  const nummer = namen[0].slice(0, -ende.length);
  return nummer.length === stellen && [...nummer].every((zeichen) => ZIFFERN.includes(zeichen));
}

export function ausschlussFreigegeben(pfad, sql, namenImOrdner) {
  const freigabe = FREIGEGEBENE_LOESCHUNGEN.find((eintrag) => istFreigegebeneDatei(pfad, eintrag, namenImOrdner));
  if (freigabe === undefined) return false;
  const zeilen = sql.split("\n");
  return zeilen.every((zeile, stelle) => !enthaeltAusschluss(zeile) || freigabe.anweisungen.get(zeile)?.has(zeilen[stelle + 1]));
}

function unerlaubterAusschluss(pfad) {
  const sql = readFileSync(pfad, "utf8");
  return enthaeltAusschluss(sql) && !ausschlussFreigegeben(pfad, sql, migrationsNamenImOrdner());
}

function unerlaubteZeilen(pfad) {
  const zeilen = readFileSync(pfad, "utf8").split("\n").map((zeile, index) => ({ zeile, nummer: index + 1 }));
  return zeilen
    .filter(({ zeile }) => zeile.trim() !== "" && !OHNE_TRANSAKTION_FORMEN.some((form) => form.test(zeile)))
    .map(({ zeile, nummer }) => `${pfad}:${nummer}: Anweisung ist in einer Migration ohne Transaktion nicht erlaubt: ${zeile}`);
}

function startfristBefund(pfad) {
  const zeilen = readFileSync(pfad, "utf8").split("\n");
  const fristen = zeilen.filter((zeile) => OHNE_TRANSAKTION_FORMEN[1].test(zeile)).map((zeile) => Number(FRIST_ZEILE.exec(zeile)[1]));
  const indizes = zeilen.filter((zeile) => INDEX_ZEILE.test(zeile)).length;
  const schlimmster = Math.max(0, ...fristen) * ANWEISUNGEN_JE_INDEX * indizes;
  return schlimmster > STARTFRIST_SEKUNDEN
    ? [`${pfad}: schlimmster Fall ${schlimmster} s (statement_timeout × 2 × Indizes) liegt über der Startfrist der wartenden Instanz von ${STARTFRIST_SEKUNDEN} s`]
    : [];
}

function migrationsBefunde(dateien) {
  const falscheEndung = dateien.filter((pfad) => !SQUAWK_ENDUNG.test(pfad)).map((pfad) => `${pfad}: keine .sql-Datei, Squawk würde sie nie prüfen`);
  const ausschluss = dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad) && unerlaubterAusschluss(pfad));
  const zeilen = dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad) && ohneTransaktion(pfad)).flatMap(unerlaubteZeilen);
  const startfrist = dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad) && ohneTransaktion(pfad)).flatMap(startfristBefund);
  return [...falscheEndung, ...zeilen, ...startfrist, ...ausschluss.map((pfad) => `${pfad}: squawk-ignore schaltet eine Squawk-Regel ab; das ist eine Lockerung und braucht die Freigabe von Antonio`)];
}

function squawkLaeuft(dateien) {
  const programm = join(WERKZEUGE, "node_modules/.bin/squawk");
  if (!existsSync(programm)) {
    console.log("Squawk fehlt: erst npm ci ausführen.");
    return false;
  }
  const grundArgs = ["-c", join(WERKZEUGE, "tools/basis/squawk.toml"), "--reporter", "gcc"];
  const ohne = dateien.filter(ohneTransaktion);
  const mit = dateien.filter((pfad) => !ohneTransaktion(pfad));
  const mitGruen = mit.length === 0 || lauf(programm, [...grundArgs, ...mit]);
  const ohneGruen = ohne.length === 0 || lauf(programm, [...grundArgs, "--no-assume-in-transaction", ...ohne]);
  return mitGruen && ohneGruen;
}

function migrationsNamenImOrdner() {
  return existsSync(MIGRATIONEN) ? readdirSync(MIGRATIONEN).filter((name) => SQUAWK_ENDUNG.test(name)) : null;
}

function ohneSqlKommentare(sql) {
  if (UNSICHERES_SQL.test(sql)) return sql;
  return sql.replace(SQL_KOMMENTAR, (treffer) => (treffer.startsWith("--") || treffer.startsWith("/*") ? " " : treffer));
}

function zerstoerend(pfad) {
  try {
    const sql = ohneSqlKommentare(readFileSync(pfad, "utf8"));
    return ZERSTOERENDE_MUSTER.some((muster) => muster.test(sql));
  } catch {
    return true;
  }
}

function migrationenEinstufen(basis) {
  const dateien = geaenderteMigrationen(basis);
  const einstufung = dateien.length === 0 ? "keine-migration" : dateien.some(zerstoerend) ? "zerstoerend" : "nicht-zerstoerend";
  console.log(`Einstufung: ${einstufung}`);
  return true;
}

function migrationenPruefen(basis, argv) {
  if (argv.includes("--einstufung")) return migrationenEinstufen(basis);
  const dateien = geaenderteMigrationen(basis);
  if (dateien.length === 0) {
    console.log("Migrationen: keine geänderte Migration.");
    return true;
  }
  const befunde = migrationsBefunde(dateien);
  for (const befund of befunde) console.log(befund);
  const squawk = squawkLaeuft(dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad)));
  return befunde.length === 0 && squawk;
}

function abhaengigkeiten(wurzel) {
  const { stdout } = spawnSync(join(process.cwd(), DEPCRUISE), [...ARCHITEKTUR_ORDNER, "--config", ".dependency-cruiser.cjs", "--output-type", "json"], {
    cwd: wurzel,
    encoding: "utf8",
    maxBuffer: GROSSE_AUSGABE,
  });
  return JSON.parse(stdout);
}

export function verstoesseAus(graph) {
  return graph.summary.violations.flatMap(({ rule, from, to, cycle = [] }) => (rule.name === "keine-ordnerzyklen" ? [from, to, ...cycle.map(({ name }) => name)].map((ordner) => `${rule.name}: ${ordner}`) : [`${rule.name}: ${from} → ${to}`]));
}

function bausteinkarteBefunde(graph = abhaengigkeiten(process.cwd())) {
  const { zuordnung, javascript, eingaenge, innereien, richtung, altlast, zusammenfassung } = bausteinBefunde(graph.modules);
  return { befunde: [...zuordnung, ...javascript, ...eingaenge, ...innereien, ...richtung, ...altlast], zusammenfassung };
}

function betrifftDatei(befund, datei) {
  return befund.startsWith(`${datei} → `) || (!befund.includes(" → ") && befund.includes(` ${datei} `));
}

function basisVerstoesse(basis, zwischenspeichern) {
  const ablage = join(tmpdir(), `architektur-basis-${git(["rev-parse", basis])}.json`);
  if (zwischenspeichern && existsSync(ablage)) return JSON.parse(readFileSync(ablage, "utf8"));
  const ordner = mkdtempSync(join(tmpdir(), "architektur-basis-"));
  try {
    git(["worktree", "add", "--quiet", "--detach", ordner, basis]);
    if (!existsSync(join(ordner, "node_modules"))) symlinkSync(join(process.cwd(), "node_modules"), join(ordner, "node_modules"));
    const bekannt = verstoesseAus(abhaengigkeiten(ordner));
    if (!zwischenspeichern) return bekannt;
    const entwurf = `${ablage}.${process.pid}`;
    writeFileSync(entwurf, JSON.stringify(bekannt));
    renameSync(entwurf, ablage);
    return bekannt;
  } finally {
    git(["worktree", "remove", "--force", ordner]);
    rmSync(ordner, { recursive: true, force: true });
  }
}

export function architekturBefunde(basis, datei) {
  const graph = datei === undefined ? undefined : abhaengigkeiten(process.cwd());
  const karte = bausteinkarteBefunde(graph);
  const bekannt = basisVerstoesse(basis, graph !== undefined);
  const neu = neueVerstoesse(bekannt, verstoesseAus(graph ?? abhaengigkeiten(process.cwd())));
  if (datei === undefined) return { neu, karte: karte.befunde, bekannt: bekannt.length, zusammenfassung: karte.zusammenfassung };
  return { neu: neu.filter((verstoss) => verstoss.includes(`: ${datei} → `)), karte: datei === BAUSTEINKARTE ? karte.befunde : karte.befunde.filter((befund) => betrifftDatei(befund, datei)), bekannt: bekannt.length };
}

function graph() {
  const nutzer = new Map();
  for (const { source, dependencies } of abhaengigkeiten(process.cwd()).modules) {
    for (const { resolved } of dependencies) nutzer.set(resolved, [...(nutzer.get(resolved) ?? []), source]);
  }
  return nutzer;
}

function testTiefen(dateien, nutzer) {
  const tiefen = new Map(dateien.filter((pfad) => TESTDATEI.test(pfad)).map((pfad) => [pfad, 0]));
  const gesehen = new Set(dateien);
  let rand = dateien;
  for (let tiefe = 0; rand.length > 0; tiefe += 1) {
    const naechste = [...new Set(rand.flatMap((pfad) => nutzer.get(pfad) ?? []))].filter((pfad) => !gesehen.has(pfad));
    for (const pfad of naechste) {
      gesehen.add(pfad);
      if (TESTDATEI.test(pfad)) tiefen.set(pfad, tiefe);
    }
    rand = naechste;
  }
  return tiefen;
}

function testsMitText(texte) {
  const { status, stdout } = spawnSync("git", ["grep", "-l", "-F", "--untracked", ...texte.flatMap((text) => ["-e", text]), "--", "test"], { encoding: "utf8" });
  if (status === 1) return [];
  if (status !== 0) throw new Error(`git grep für ${texte[0]} fehlgeschlagen (Status ${status})`);
  return stdout.split("\n").filter(Boolean);
}

function widgetLeser(nutzer) {
  return [...testsMitText([SEITENABRUF]), ...(nutzer.get(SEITENREGISTER) ?? []).filter((pfad) => pfad.startsWith("test/"))];
}

function mitWidgetLesern(nutzer, dateien) {
  const ausgeliefert = dateien.filter((datei) => AUSGELIEFERT.test(datei));
  if (ausgeliefert.length === 0) return nutzer;
  const leser = widgetLeser(nutzer);
  return new Map([...nutzer, ...ausgeliefert.map((pfad) => [pfad, [...(nutzer.get(pfad) ?? []), ...leser]])]);
}

function textLeser(datei) {
  const name = posix.basename(datei);
  return testsMitText([datei, `"${name}"`, `'${name}'`, `\`${name}\``]);
}

function mitTextLesern(nutzer, dateien) {
  return new Map([...nutzer, ...dateien.filter((datei) => !/\.[cm]?[jt]s$/.test(datei)).map((pfad) => [pfad, [...(nutzer.get(pfad) ?? []), ...textLeser(pfad)]])]);
}

export function betroffeneTests(dateien, nutzer = graph()) {
  const tiefen = testTiefen(dateien, mitTextLesern(mitWidgetLesern(nutzer, dateien), dateien));
  const alle = [...tiefen.keys()].sort();
  return { direkt: alle.filter((pfad) => tiefen.get(pfad) === 0), alle };
}

function blatt(eintrag) {
  return typeof eintrag === "string" ? eintrag : JSON.stringify(eintrag);
}

function eintraege(wert, lage, schluessel = "") {
  const { ohneZahl, liste } = lage;
  const dazu = (name, anzahl) => liste.set(name, (liste.get(name) ?? 0) + anzahl);
  if (typeof wert === "number") dazu(schluessel, wert);
  else if (typeof wert === "string") dazu(`${schluessel}|${wert}`, 1);
  else if (Array.isArray(wert)) for (const eintrag of wert) dazu(`${schluessel}|${blatt(eintrag)}`, ohneZahl);
  else if (wert !== null && typeof wert === "object") {
    for (const [name, eintrag] of Object.entries(wert)) eintraege(eintrag, lage, `${schluessel}|${name}`);
  }
  return liste;
}

export function bestandAuf(stand, { datei, feld, ohneZahl = 1 }) {
  const text = stand === null ? (existsSync(datei) ? readFileSync(datei, "utf8") : "") : spawnSync("git", ["show", `${stand}:${datei}`], { encoding: "utf8" }).stdout;
  if (!text) return new Map();
  const inhalt = JSON.parse(text);
  return eintraege(feld === undefined ? inhalt : inhalt[feld], { ohneZahl, liste: new Map() });
}

export function feldFehlt(stand, { datei, feld }) {
  if (feld === undefined) return false;
  const text = spawnSync("git", ["show", `${stand}:${datei}`], { encoding: "utf8" }).stdout;
  return Boolean(text) && !Object.hasOwn(JSON.parse(text), feld);
}

function teilersetzungen(text, muster, ersatz) {
  let staende = [{ aus: "", ende: 0 }];
  for (const fund of text.matchAll(muster)) {
    const nach = fund.index + fund[0].length;
    staende = staende.flatMap(({ aus, ende }) => {
      const davor = aus + text.slice(ende, fund.index);
      return [{ aus: davor + fund[0], ende: nach }, { aus: davor + ersatz(fund), ende: nach }];
    });
  }
  return staende.map(({ aus, ende }) => aus + text.slice(ende));
}

function vorherformen(name) {
  const ohneTs = teilersetzungen(name, TS_ENDUNG, () => ".js");
  return new Set(ohneTs.flatMap((text) => teilersetzungen(text, ORDNER_UMZUG, (fund) => `${fund[1]}/${fund[2]}`)));
}

function ohneUmzug(vorher, jetzt) {
  const verschwunden = new Map([...vorher].map(([name, anzahl]) => [name, anzahl - (jetzt.get(name) ?? 0)]));
  return [...jetzt].filter(([name, anzahl]) => {
    const kandidaten = [...vorherformen(name)].filter((alt) => alt !== name);
    let offen = anzahl - (vorher.get(name) ?? 0);
    while (offen > 0 && !vorher.has(name)) {
      const alt = kandidaten.find((kandidat) => !jetzt.has(kandidat) && (verschwunden.get(kandidat) ?? 0) > 0);
      if (alt === undefined) break;
      const umgezogen = Math.min(offen, verschwunden.get(alt));
      verschwunden.set(alt, verschwunden.get(alt) - umgezogen);
      offen -= umgezogen;
    }
    return offen > 0;
  }).map(([name]) => name);
}

export function gewachseneEintraege(vorher, jetzt) {
  return ohneUmzug(vorher, jetzt).map((name) => name.slice(1));
}

export function neueVerstoesse(bekannt, kopf) {
  return ohneUmzug(...[bekannt, kopf].map((liste) => new Map([...new Set(liste)].map((verstoss) => [verstoss, 1]))));
}

const ESC = "\u001B";
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, "g");
const NEU_UMGEZOGEN = `${ESC}[34m+`;
const ALT_UMGEZOGEN = `${ESC}[36m-`;
const UMZUG_FARBEN = [
  "color.diff.new=green",
  "color.diff.old=red",
  ...["newMoved", "newMovedAlternative", "newMovedDimmed", "newMovedAlternativeDimmed"].map((name) => `color.diff.${name}=blue`),
  ...["oldMoved", "oldMovedAlternative", "oldMovedDimmed", "oldMovedAlternativeDimmed"].map((name) => `color.diff.${name}=cyan`),
].flatMap((wert) => ["-c", wert]);

function zeileEintragen(bereiche, datei, zeilennummer) {
  const letzter = bereiche.at(-1);
  if (letzter?.datei === datei && letzter.bis === zeilennummer - 1) letzter.bis = zeilennummer;
  else bereiche.push({ datei, von: zeilennummer, bis: zeilennummer });
}

function kopfzeile(zustand, zeile) {
  const kopf = HUNK.exec(zeile);
  if (kopf) return { ...zustand, offen: Number(kopf[1] ?? 1) + Number(kopf[3] ?? 1), nummer: Number(kopf[2]) };
  if (!zeile.startsWith("+++ ")) return zustand;
  return { ...zustand, datei: zeile.startsWith(NEUE_DATEI) && CODE.test(zeile) ? zeile.slice(NEUE_DATEI.length) : null };
}

function inhaltszeile(zustand, roh, ergebnis) {
  const zeile = roh.replace(ANSI, "");
  const text = zeile.slice(1);
  const neu = zeile.startsWith("+");
  if (neu && zustand.datei !== null) ergebnis.neue.push({ datei: zustand.datei, nummer: zustand.nummer, text, umgezogen: roh.startsWith(NEU_UMGEZOGEN) });
  if (!neu && roh.startsWith(ALT_UMGEZOGEN)) ergebnis.verschwunden.set(text, (ergebnis.verschwunden.get(text) ?? 0) + 1);
  return { ...zustand, offen: zustand.offen - 1, nummer: zustand.nummer + Number(neu) };
}

function diffZeilen(basis) {
  const ergebnis = { neue: [], verschwunden: new Map() };
  const rohdiff = git([...UMZUG_FARBEN, "diff", "-U0", "--no-ext-diff", "--color=always", "--color-moved=blocks", "--color-moved-ws=no", basis, "--", "src"]);
  rohdiff.split("\n").reduce((zustand, roh) => {
    const zeile = roh.replace(ANSI, "");
    if (zustand.offen === 0) return kopfzeile(zustand, zeile);
    return zeile.startsWith("+") || zeile.startsWith("-") ? inhaltszeile(zustand, roh, ergebnis) : zustand;
  }, { datei: null, nummer: 0, offen: 0 });
  return ergebnis;
}

const REASON_FELD = String.raw`(?:reason:|(?:export )?const \w*_REASON =)`;
const PREISQUELLE_FELD = "preisquelle:";
const DOKU_FELDER = {
  "src/kundenkonto/route-policy.js": REASON_FELD,
  "src/billing/cost-ledger-map.ts": PREISQUELLE_FELD,
  "src/begriffe/kostenarten.ts": PREISQUELLE_FELD,
};
const TEXTSTUECK = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60\\$]|\\.|\$(?!\{))*\x60)`;

function istDokuZeile(zeilen, index, feld) {
  const stueck = new RegExp(String.raw`^\s*(${feld})?\s*${TEXTSTUECK}\s*[+,;]?\s*$`).exec(zeilen[index]);
  if (!stueck) return false;
  if (stueck[1]) return true;
  const davor = zeilen[index - 1] ?? "";
  if (new RegExp(String.raw`^\s*${feld}\s*$`).test(davor)) return true;
  return davor.trimEnd().endsWith("+") && istDokuZeile(zeilen, index - 1, feld);
}

function istDoku(datei, nummer) {
  const feld = DOKU_FELDER[datei];
  return feld !== undefined && istDokuZeile(readFileSync(datei, "utf8").split("\n"), nummer - 1, feld);
}

export function geaenderteBereiche(basis) {
  const { neue, verschwunden } = diffZeilen(basis);
  const bereiche = [];
  for (const { datei, nummer, text, umgezogen } of neue) {
    if (umgezogen && (verschwunden.get(text) ?? 0) > 0) verschwunden.set(text, verschwunden.get(text) - 1);
    else if (!istDoku(datei, nummer)) zeileEintragen(bereiche, datei, nummer);
  }
  return bereiche;
}

function istBrowsersuche(knoten) {
  if (knoten.type === "FunctionDeclaration" || knoten.type === "VariableDeclarator") return knoten.id?.name === "findChrome";
  if (knoten.type === "AssignmentExpression") return knoten.left.name === "findChrome";
  if (knoten.type !== "MemberExpression" || knoten.object.type !== "MemberExpression") return false;
  const { object, property } = knoten.object;
  const name = knoten.computed ? festerText(knoten.property) : knoten.property.name;
  return object.name === "process" && property.name === "env" && name === "CHROME_BIN";
}

function sucheBrowserSelbst(pfad) {
  const text = readFileSync(pfad, "utf8");
  if (!BROWSERSUCHE.test(text)) return false;
  const { parse, VisitorKeys } = createRequire(import.meta.url)("espree");
  const baum = laufzeitBaum(pfad, text, (quelle) => parse(quelle, { ecmaVersion: "latest", sourceType: pfad.endsWith(".cjs") ? "commonjs" : "module" }));
  if (baum === undefined) throw new Error(`${pfad} ist nicht lesbar; die Auswahl der Widget-Browserdateien kann sie nicht prüfen.`);
  return alleKnoten({ ast: baum, visitorKeys: VisitorKeys }).some(istBrowsersuche);
}

function widgetBrowserDateien(nutzer = graph()) {
  if (!existsSync(WIDGET_RAHMEN)) throw new Error(`${WIDGET_RAHMEN} fehlt: die Widget-Browsertests laufen sonst still ohne festes Chromium.`);
  const dateien = betroffeneTests([WIDGET_RAHMEN], nutzer).alle;
  if (dateien.length === 0) throw new Error(`Keine Testdatei lädt ${WIDGET_RAHMEN}: die Liste der Widget-Browserdateien ist leer.`);
  const eigene = git(["ls-files", "--cached", "--others", "--exclude-standard", "test"]).split("\n").filter((pfad) => CODE.test(pfad) && pfad !== WIDGET_RAHMEN && existsSync(pfad) && sucheBrowserSelbst(pfad));
  if (eigene.length > 0) throw new Error(`Diese Dateien suchen selbst einen Browser statt ${WIDGET_RAHMEN} zu nutzen: ${eigene.join(", ")}`);
  return dateien;
}

function widgetBrowser(basis) {
  const nutzer = graph();
  const alle = widgetBrowserDateien(nutzer);
  const regeln = alle.filter((pfad) => pfad.startsWith(WIDGET_REGELN));
  const aeltere = alle.filter((pfad) => !regeln.includes(pfad));
  const geaenderte = git(["diff", "--name-only", basis]).split("\n").filter(Boolean);
  const vorhandene = geaenderte.filter((pfad) => existsSync(pfad));
  const erreicht = betroffeneTests(vorhandene, nutzer).alle;
  const ausTestdateien = betroffeneTests(vorhandene.filter((pfad) => pfad.startsWith("test/")), nutzer).alle;
  const traeger = (pfad) => pfad === WIDGET_RAHMEN || WIDGET_TRAEGER.some((eintrag) => pfad.startsWith(eintrag));
  const aeltereBetroffen = erreicht.some((pfad) => aeltere.includes(pfad)) || geaenderte.some((pfad) => aeltere.includes(pfad) || traeger(pfad));
  const regelnBetroffen = geaenderte.some((pfad) => traeger(pfad) || regeln.includes(pfad) || WIDGET_QUELLEN.some((quelle) => pfad.startsWith(quelle))) || ausTestdateien.some((pfad) => regeln.includes(pfad));
  const dateien = [...(aeltereBetroffen ? aeltere : []), ...(regelnBetroffen ? regeln : [])];
  return { dateien, betroffen: dateien.length > 0, alle };
}

function widgetBrowserAusgeben(argv) {
  try {
    const { dateien, betroffen } = argv.includes("--alle") ? { dateien: widgetBrowserDateien(), betroffen: true } : widgetBrowser(basisAus(argv));
    console.log(JSON.stringify({ betroffen, dateien: betroffen ? dateien : [] }, null, JSON_EINZUG));
    return true;
  } catch (fehler) {
    console.error(`widget-browser: ${fehler.message}`);
    return false;
  }
}

function ohneWidgetBrowser(tests, basis) {
  if (!existsSync(WIDGET_RAHMEN)) return tests;
  const { dateien, alle } = widgetBrowser(basis);
  return tests.filter((pfad) => !alle.includes(pfad) || dateien.includes(pfad));
}

function mutationTests(basis) {
  const geaendert = new Set(git(["diff", "--name-only", "--diff-filter=AMR", basis, "--", "test"]).split("\n"));
  const tests = ohneWidgetBrowser(git(["ls-files", "test"]).split("\n").filter((pfad) => TESTDATEI.test(pfad) && !pfad.startsWith(SZENARIO_ORDNER)).sort(), basis);
  return { tests, geaendert: tests.filter((pfad) => geaendert.has(pfad)) };
}

const merkmaleIn = (text) => [...new Set([...text.replaceAll(LEERER_TEXT, "").matchAll(MERKMAL)].map(([, zeichenkette, name]) => zeichenkette ?? name))];

function textMitGenanntemJson(testdatei) {
  if (!existsSync(testdatei)) return "";
  const text = readFileSync(testdatei, "utf8");
  const genannt = [...text.matchAll(GENANNTES_JSON)].flatMap(([, pfad]) => [resolve(pfad), resolve(dirname(testdatei), pfad)]);
  return [text, ...[...new Set(genannt)].filter((pfad) => existsSync(pfad)).map((pfad) => readFileSync(pfad, "utf8"))].join("\n");
}

export function mutantReihenfolge({ tests, geaendert = [], dauer = {}, umfeld = "" }, zeile) {
  const langsam = (pfad) => (dauer[pfad] ?? 0) >= LANGSAME_TESTDATEI_MS;
  const [inZeile, imUmfeld] = [zeile, umfeld].map(merkmaleIn);
  const treffer = new Map(tests.map((pfad) => {
    const text = textMitGenanntemJson(pfad);
    const zaehle = (merkmale) => merkmale.filter((merkmal) => text.includes(merkmal)).length;
    return [pfad, { zeile: zaehle(inZeile), umfeld: zaehle(imUmfeld) }];
  }));
  const mehrTreffer = (links, rechts, bereich) => treffer.get(rechts)[bereich] - treffer.get(links)[bereich];
  return [...tests].sort((links, rechts) => Number(geaendert.includes(rechts)) - Number(geaendert.includes(links)) || Number(langsam(links)) - Number(langsam(rechts)) || mehrTreffer(links, rechts, "zeile") || mehrTreffer(links, rechts, "umfeld") || links.localeCompare(rechts));
}

export function mutantKandidaten(plan, zeile, hoechstens) {
  const zeitMs = plan.zeitMs ?? Infinity;
  const rang = mutantReihenfolge(plan, zeile);
  const geaendert = plan.geaendert ?? [];
  const dauer = (datei) => plan.dauer?.[datei] ?? 0;
  let summe = 0;
  const auswahl = rang.filter((datei, platz) => {
    if (geaendert.includes(datei)) return true;
    if (platz >= hoechstens && dauer(datei) < LANGSAME_TESTDATEI_MS) return false;
    summe += dauer(datei);
    return summe <= zeitMs;
  });
  return { auswahl };
}

function ohneWerkzeugSteuerung(quelle) {
  return Object.fromEntries(Object.entries(quelle).filter(([name]) => !WERKZEUG_STEUERUNG.includes(name)));
}

function mitAusgabeDatei({ mitAusgabe, ablage }, ablauf) {
  if (!mitAusgabe) return ablauf("ignore").then((gruen) => ({ gruen }));
  const ordner = mkdtempSync(join(ablage, "ausgabe-"));
  const pfad = join(ordner, "ausgabe.txt");
  const kennung = openSync(pfad, "w");
  return ablauf(["ignore", kennung, kennung]).then((gruen) => {
    closeSync(kennung);
    return { gruen, ausgabe: gruen ? "" : readFileSync(pfad, "utf8") };
  }).finally(() => rmSync(ordner, { recursive: true, force: true }));
}

async function testdateiGruen(datei, { mitMutant, fristMs, mitAusgabe } = {}, lauf) {
  const { laeufe, kopien, gestartet, aktiv } = lauf;
  gestartet.push(datei);
  const eintrag = { datei, start: Date.now() };
  aktiv.add(eintrag);
  const umgebung = { ...ohneWerkzeugSteuerung(env), NODE_ENV: "test", NODE_V8_COVERAGE: undefined, ...(mitMutant && { [VORLAGEN_FRISCH]: "1" }) };
  const ergebnis = await mitAusgabeDatei({ mitAusgabe, ablage: kopien.ablage }, (stdio) => starteLauf(["test/testbaenke-run.mjs", "regression", datei], { cwd: mitMutant ? kopien.mitFehler : kopien.kontrolle, env: umgebung, stdio, fristMs }, laeufe)).finally(() => aktiv.delete(eintrag));
  return { ...ergebnis, zeitueberschritten: !ergebnis.gruen && fristMs !== undefined && Date.now() - eintrag.start >= fristMs };
}

export { ausgefuehrteStellen };

const abdeckungDateien = (muster) => (existsSync(env[ABDECKUNG] ?? "") ? readdirSync(env[ABDECKUNG]).filter((name) => muster.test(name)).map((name) => JSON.parse(readFileSync(join(env[ABDECKUNG], name), "utf8"))) : []);

function stellenLaden() {
  const pfad = env[STELLEN];
  if (pfad === undefined || !existsSync(pfad)) return {};
  const stellen = JSON.parse(readFileSync(pfad, "utf8"));
  return Object.fromEntries(Object.entries(stellen).filter(([, { datei }]) => existsSync(datei)).map(([kennung, { datei, offset }]) => [kennung, { quelle: datei, datei: realpathSync(resolve(datei)), offset }]));
}

function abdeckungLaden() {
  const dateien = abdeckungDateien(ABDECKUNG_LAUF);
  const stellen = stellenLaden();
  if (dateien.length === 0 || Object.keys(stellen).length === 0) return { abdeckung: {}, bekannt: {} };
  const blobs = Object.fromEntries([...new Set(Object.values(stellen).map(({ quelle }) => quelle))].map((quelle) => [quelle, git(["hash-object", quelle])]));
  const zugeordnet = abdeckungZuordnen({ dateien, stellen, blobs, melden: (zeile) => console.log(zeile) });
  return { abdeckung: zugeordnet, bekannt: Object.fromEntries(Object.keys(stellen).map((kennung) => [kennung, true])) };
}
const dauerLaden = () => Object.assign({}, ...abdeckungDateien(DAUER_TEIL));

function ausgabeKurz(ausgabe) {
  const zeilen = ausgabe.split("\n").filter((zeile) => zeile.trim() !== "").slice(-BASIS_ROT_ZEILEN);
  return zeilen.map((zeile) => `  ${zeile}`).join("\n").slice(-BASIS_ROT_ZEICHEN);
}

export function basisRotZeilen({ schluessel, ausgeschlossen = [], basisRotAusgabe = {} }) {
  return ausgeschlossen.flatMap((datei) => [`Basis rot: ${datei} war bei ${schluessel} zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen`, ...(basisRotAusgabe[datei] ? [basisRotAusgabe[datei]] : [])]);
}

function ausgeschlossenFelder(ausgeschlossen, basisRotAusgabe) {
  return { ...(ausgeschlossen.length > 0 && { ausgeschlossen }), ...(Object.keys(basisRotAusgabe).length > 0 && { basisRotAusgabe }) };
}

async function kontrolleOhneMutant(datei, lauf, beendet) {
  let kontrolllauf = { gruen: false };
  for (let kontrolle = 0; kontrolle < KONTROLLLAEUFE && !kontrolllauf.gruen && !beendet(); kontrolle += 1) kontrolllauf = await testdateiGruen(datei, { mitMutant: false, mitAusgabe: true }, lauf);
  return kontrolllauf;
}

const stelleUnbekannt = (bekannt, id) => Object.keys(bekannt).length > 0 && !(id in bekannt);

const gleichzeitigeTestdateien = () => (schwerErlaubt() || tiefe() !== 0 ? MUTATION_PARALLEL : MUTATION_PARALLEL_LOKAL);

function passendeTests(plan, { datei: quelle, id }) {
  if (GEBUENDELT.test(quelle)) {
    const { alle } = betroffeneTests([quelle], plan.nutzer);
    return plan.tests.filter((datei) => alle.includes(datei));
  }
  const unbekannt = stelleUnbekannt(plan.bekannt, id);
  return plan.tests.filter((datei) => unbekannt || (plan.abdeckung[datei] ?? [id]).includes(id));
}

async function mutantGegenTests(plan, { datei: quelle, id, merkmale, umfeld }) {
  const start = Date.now();
  const { basisRot, laeufe, kopien } = plan;
  const parallel = gleichzeitigeTestdateien();
  const passend = passendeTests(plan, { datei: quelle, id });
  const { auswahl: offen } = mutantKandidaten({ ...plan, umfeld, tests: passend.filter((datei) => !basisRot.has(datei)), zeitMs: MUTANT_FRIST_MS * parallel * MUTANT_ZEITANTEIL }, merkmale, MUTANT_TESTS_HOECHSTENS);
  const ausgeschlossen = [];
  const basisRotAusgabe = {};
  const stand = { test: null, frist: false, liefNoch: [], geprueft: 0 };
  const lauf = { laeufe, kopien, gestartet: [], aktiv: new Set() };
  const ende = Math.min(plan.frist, start + MUTANT_FRIST_MS);
  const beendet = () => stand.test !== null || stand.frist;
  const fristErreicht = () => {
    if (beendet()) return;
    stand.frist = true;
    stand.liefNoch = [...lauf.aktiv].map(({ datei, start }) => ({ datei, sekunden: Math.round((Date.now() - start) / SEKUNDE_MS) }));
    beendeRestlaeufe(lauf.laeufe);
  };
  const mitMutantLaufen = async (datei) => {
    const gelaufen = await testdateiGruen(datei, { mitMutant: true, fristMs: MUTANT_TESTDATEI_FRIST_MS }, lauf);
    if (gelaufen.gruen) stand.geprueft += 1;
    return gelaufen;
  };
  const mitMutantEinTimeoutUnterLastBestaetigen = async (datei) => {
    if (beendet() || (await mitMutantLaufen(datei)).gruen || beendet()) return;
    stand.test = datei;
    beendeRestlaeufe(lauf.laeufe);
  };
  const pruefe = async (datei) => {
    if (beendet()) return;
    const ersterLauf = await mitMutantLaufen(datei);
    if (ersterLauf.gruen || beendet()) return;
    const kontrolllauf = await kontrolleOhneMutant(datei, lauf, beendet);
    if (beendet()) return;
    if (!kontrolllauf.gruen) {
      basisRot.add(datei);
      ausgeschlossen.push(datei);
      if (kontrolllauf.ausgabe?.trim()) basisRotAusgabe[datei] = ausgabeKurz(kontrolllauf.ausgabe);
      return;
    }
    if (!ersterLauf.zeitueberschritten) {
      stand.test = datei;
      beendeRestlaeufe(lauf.laeufe);
      return;
    }
    return mitMutantEinTimeoutUnterLastBestaetigen(datei);
  };
  const arbeiter = async () => {
    while (stand.test === null && offen.length > 0 && !stand.frist) {
      stand.frist = Date.now() > ende;
      if (!stand.frist) await pruefe(offen.shift());
    }
  };
  const fristUhr = setTimeout(fristErreicht, Math.max(0, ende - Date.now()));
  await Promise.all(Array.from({ length: parallel }, arbeiter));
  clearTimeout(fristUhr);
  const { ergebnis, unbemerkt } = mutantErgebnis({ passend: passend.length, geprueft: stand.geprueft, ausgeschlossen: passend.filter((datei) => basisRot.has(datei)).length, frist: stand.frist });
  const urteil = stand.test === null ? { ergebnis, ...(unbemerkt && { unbemerkt }), ...(stand.liefNoch.length > 0 && { liefNoch: stand.liefNoch }) } : { ergebnis: GETOETET, test: stand.test };
  return { ...urteil, ...ausgeschlossenFelder(ausgeschlossen, basisRotAusgabe), dauer: Math.round((Date.now() - start) / SEKUNDE_MS), laeufe: lauf.gestartet.length };
}

const teilNummer = () => Number(env.TEIL ?? 0);
const teilAnzahl = () => Number(env.TEILE ?? 1);

export function fehlerDesTeils(fehler, { teil, teile }) {
  return fehler.filter((eintrag, index) => index % teile === teil);
}

function eigeneFehler(dateien) {
  const alle = dateien.flatMap(([datei, { mutants, source }]) => mutants.map((fehler) => ({ datei, source, fehler })));
  return fehlerDesTeils(alle, { teil: teilNummer(), teile: teilAnzahl() });
}

function fehlerBeschreiben({ datei, source, fehler }) {
  const { id, mutatorName, replacement, location } = fehler;
  return {
    schluessel: `${datei}:${location.start.line}/${id}`,
    mutation: `${mutatorName}: ${replacement}`.replaceAll(/\s+/g, " ").replaceAll(/[|`]/g, "'").slice(0, MUTATION_ANZEIGE),
    ...codePaar(originalAn(source, fehler), replacement),
  };
}

function mutantenZeilen(dateien) {
  const zeilen = dateien.flatMap(([datei, { mutants }]) => mutants.map(({ location, mutatorName }) => `${datei}:${location.start.line} ${mutatorName}`));
  const proDatei = dateien.filter(([, { mutants }]) => mutants.length > 0).map(([datei, { mutants }]) => `${datei}: ${mutants.length} Mutanten`);
  return { anzahl: zeilen.length, zeilen: [...zeilen, ...proDatei] };
}

export function teileAnzahl(mutanten) {
  return Math.min(TEILE_HOECHSTENS, Math.max(1, Math.ceil(mutanten / MUTANTEN_JE_TEIL)));
}

function zaehlungAusgeben(dateien) {
  const { anzahl, zeilen } = mutantenZeilen(dateien);
  const teile = teileAnzahl(anzahl);
  for (const zeile of zeilen) console.log(zeile);
  console.log(`${anzahl} Mutanten, ${teile} Teile`);
  return teile;
}

function stellenAus(dateien) {
  return Object.fromEntries(dateien.flatMap(([datei, { mutants, source }]) => mutants.map(({ id, location }) => [id, { datei, offset: offsetIn(source, location.start) }])));
}

function teileSchreiben(dateien) {
  const teile = zaehlungAusgeben(dateien);
  if (env[STELLEN]) {
    mkdirSync(dirname(env[STELLEN]), { recursive: true });
    writeFileSync(env[STELLEN], JSON.stringify(stellenAus(dateien)));
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `teile=${JSON.stringify(Array.from({ length: teile }, (leer, index) => index + 1))}\n`);
  return true;
}

function fehlerKlassen() {
  const dateien = readdirSync("src", { recursive: true }).filter((name) => CODE_DATEI.test(name));
  const erben = dateien.flatMap((name) => [...readFileSync(join("src", name), "utf8").matchAll(KLASSE_ERBT)]);
  const klassen = new Set(EINGEBAUTE_FEHLER);
  let bisher = 0;
  while (klassen.size > bisher) {
    bisher = klassen.size;
    for (const [, name, basis] of erben) if (klassen.has(basis)) klassen.add(name);
  }
  return klassen;
}

const PROTOKOLL_TEILE_AUCH_IN_STRYKER_WEICHE = { ParenthesizedExpression: ["expression"], LogicalExpression: ["left", "right"], ConditionalExpression: ["consequent", "alternate"] };

function istProtokoll(knoten) {
  return PROTOKOLL_NAMEN.has(knoten?.name ?? knoten?.property?.name) || (PROTOKOLL_TEILE_AUCH_IN_STRYKER_WEICHE[knoten?.type] ?? []).some((teil) => istProtokoll(knoten[teil]));
}

export function textIgnorierer() {
  let klassen;
  const istMeldung = ({ type, callee }) => (AUFRUFE.has(type) && (istProtokoll(callee.object) || (callee.name ?? callee.property?.name) === "audit")) || (type === "NewExpression" && (klassen ??= fehlerKlassen()).has(callee.name));
  return {
    shouldIgnore(pfad) {
      const { opts } = pfad.hub.file;
      if (!TEXT_KNOTEN.has(pfad.node.type) || relative(process.cwd(), opts.filename).startsWith(TEXT_MUTIERT_UNTER)) return undefined;
      for (let kind = pfad; kind.parentPath; kind = kind.parentPath) if (kind.listKey === "arguments" && istMeldung(kind.parentPath.node)) return TEXT_GRUND;
      return undefined;
    },
  };
}

const fehlerIn = (bereiche) => fehlerliste(bereiche, [textIgnorierer()]);

function kopienAnlegen(laeufe) {
  const ablage = mkdtempSync(join(realpathSync(tmpdir()), "mutation-"));
  process.on("exit", () => rmSync(ablage, { recursive: true, force: true, maxRetries: LOESCHVERSUCHE }));
  beiSignalEnden(() => brichLaeufeAb(laeufe));
  return { ablage, mitFehler: kopieAnlegen(join(ablage, "mit-fehler")), kontrolle: kopieAnlegen(join(ablage, "kontrolle")) };
}

function mutationVorbereiten(basis, bereiche, eigene) {
  const laeufe = neueLaeufe();
  const plan = { frist: Date.now() + MUTATION_FRIST_MS, ...mutationTests(basis), ...abdeckungLaden(), dauer: dauerLaden(), nutzer: eigene.some(({ datei }) => GEBUENDELT.test(datei)) ? graph() : undefined, basisRot: new Set(), laeufe, kopien: kopienAnlegen(laeufe) };
  console.log(`${bereiche.map(({ datei, von, bis }) => `${datei}:${von}-${bis}`).join(" ")}: ${Object.keys(plan.abdeckung).length} von ${plan.tests.length} Testdateien mit Abdeckung, zuerst die im PR geänderten: ${plan.geaendert.join(" ")}`);
  return plan;
}

async function fehlerPruefen(plan, { datei, source, fehler }) {
  const inDerKopie = join(plan.kopien.mitFehler, datei);
  writeFileSync(inDerKopie, fehlerEinsetzen(source, fehler));
  const ergebnis = await mutantGegenTests(plan, { datei, id: fehler.id, merkmale: merkmalsText(source, fehler), umfeld: merkmalsText(source, fehler, UMFELD_ZEILEN) });
  writeFileSync(inDerKopie, source);
  return ergebnis;
}

async function mutationTeil(argv) {
  const basis = basisAus(argv);
  const bereiche = geaenderteBereiche(basis);
  const dateien = await fehlerIn(bereiche);
  if (argv.includes("--zaehlen")) return teileSchreiben(dateien);
  const eigene = eigeneFehler(dateien);
  if (eigene.length === 0) return mutationUrteil([], 0);
  const start = Date.now();
  const plan = mutationVorbereiten(basis, bereiche, eigene);
  const mutanten = [];
  try {
    for (const eintrag of eigene) {
      const mutant = { ...fehlerBeschreiben(eintrag), ...(await fehlerPruefen(plan, eintrag)) };
      console.log([`${mutant.schluessel} ${mutant.mutation} → ${mutant.ergebnis} ${mutant.test ?? ""} (${mutant.dauer} s, ${mutant.laeufe} Läufe)`, ...basisRotZeilen(mutant)].join("\n"));
      mutanten.push(mutant);
    }
  } finally {
    await brichLaeufeAb(plan.laeufe);
  }
  return mutationUrteil(mutanten, (Date.now() - start) / MINUTE_MS);
}

async function mutantenVorschau(basis) {
  zaehlungAusgeben(await fehlerIn(geaenderteBereiche(basis)));
  return true;
}

export function mutationUrteil(mutanten, minuten) {
  const lebend = mutanten.filter(({ ergebnis }) => ergebnis !== GETOETET);
  const tabelle = lebend.map((mutant) => `| \`${mutant.schluessel}\` | \`${mutant.mutation}\` | ${mutant.ergebnis}${mutant.liefNoch === undefined ? "" : `, lief noch: ${mutant.liefNoch.map(({ datei, sekunden }) => `${datei} ${sekunden} s`).join(", ")}`} |`);
  const zaehlung = mutanten.length === 0 ? LEERER_LAUF : `${mutanten.length - lebend.length} von ${mutanten.length} Mutanten getötet, ${lebend.length} nicht getötet, ${minuten.toFixed(1)} min.`;
  const kopf = `### Mutation ${teilNummer() + 1}/${teilAnzahl()} auf den geänderten Zeilen unter src/\n\n${zaehlung}\n`;
  const text = [kopf, ...(tabelle.length > 0 ? ["| Mutant | Mutation | Ergebnis |", "|---|---|---|", ...tabelle, ""] : []), ...(lebend.length > 0 ? [MUTATION_AUSWEG] : [])].join("\n");
  console.log([text, ...lebend.map(datenzeile)].join("\n"));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  return lebend.length === 0;
}

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code === "EPERM";
  }
}

function sperrHalter(datei) {
  try {
    const pid = Number(readFileSync(datei, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return null;
  }
}

function sperreLegen(datei) {
  const eigene = `${datei}.${process.pid}`;
  writeFileSync(eigene, String(process.pid));
  try {
    linkSync(eigene, datei);
    return true;
  } catch (fehler) {
    if (fehler.code !== "EEXIST") throw fehler;
    return false;
  } finally {
    rmSync(eigene, { force: true });
  }
}

function verwaisteSperreRaeumen(datei) {
  const raeumen = `${datei}.raeumen`;
  if (!sperreLegen(raeumen)) {
    if (halterVerschwunden(sperrHalter(raeumen))) rmSync(raeumen, { force: true });
    return;
  }
  try {
    const pid = sperrHalter(datei);
    if (pid !== null && halterVerschwunden(pid)) rmSync(datei, { force: true });
  } finally {
    rmSync(raeumen, { force: true });
  }
}

function haeltElternlauf(datei) {
  const vermerk = Number(env[SPERRE_VERMERK]);
  return vermerk > 0 && vermerk === sperrHalter(datei) && lebt(vermerk);
}

function halterVerschwunden(pid) {
  return pid === null || pid === 0 || !lebt(pid);
}

async function sperreAbwarten({ datei, warteMs, taktMs }) {
  const frist = Date.now() + warteMs;
  let gemeldet = false;
  while (!sperreLegen(datei)) {
    const pid = sperrHalter(datei);
    if (halterVerschwunden(pid)) {
      verwaisteSperreRaeumen(datei);
      continue;
    }
    if (!gemeldet) console.log(`pruefen: warte auf anderen Prüflauf (PID ${pid})`);
    gemeldet = true;
    if (Date.now() >= frist) throw new Error(`pruefen: Abbruch, der Prüflauf mit PID ${pid} hält die Sperre ${datei} länger als ${SPERRE_WARTEN_MIN} Minuten. Lebt er noch, warte oder beende ihn; sonst starte neu.`);
    await warte(taktMs);
  }
}

function beiSignalEnden(vorher = () => {}) {
  for (const [signal, nummer] of Object.entries(SIGNALE)) {
    process.on(signal, async () => {
      await vorher();
      process.exit(EXIT_SIGNAL + nummer);
    });
  }
}

export async function nimmPruefsperre({ datei = SPERRDATEI, warteMs = SPERRE_WARTEN_MIN * MINUTE_MS, taktMs = SPERRE_TAKT_MS } = {}) {
  if (haeltElternlauf(datei)) return () => {};
  await sperreAbwarten({ datei, warteMs, taktMs });
  env[SPERRE_VERMERK] = String(process.pid);
  const frei = () => {
    if (sperrHalter(datei) === process.pid) rmSync(datei, { force: true });
  };
  process.on("exit", frei);
  beiSignalEnden();
  return frei;
}

function umbenennungsPaare(basis) {
  const felder = git(["diff", "--no-renames", "--name-status", "-z", basis, "HEAD", "--"]).split("\0");
  const nachArt = { [GELOESCHT]: new Set(), [HINZUGEFUEGT]: new Set() };
  for (let index = 0; index + 1 < felder.length; index += FELDER_JE_EINTRAG) nachArt[felder[index]]?.add(felder[index + 1]);
  return [...nachArt[GELOESCHT]].flatMap((alt) => {
    const neu = UMBENENNUNG.has(extname(alt)) ? alt.slice(0, -extname(alt).length) + UMBENENNUNG.get(extname(alt)) : undefined;
    return nachArt[HINZUGEFUEGT].has(neu) ? [{ alt, neu }] : [];
  });
}

async function baumLeser(altPfad) {
  const { parse } = await import("espree");
  const { ESLint } = await import("eslint");
  const sprache = (await new ESLint().calculateConfigForFile(altPfad).catch(() => undefined))?.languageOptions ?? {};
  return (text) => parse(text, { ecmaVersion: sprache.ecmaVersion ?? "latest", sourceType: sprache.sourceType ?? "module", ecmaFeatures: sprache.parserOptions?.ecmaFeatures ?? {}, range: true });
}

function laufzeitBaum(pfad, text, lesen) {
  try {
    return lesen(pfad.endsWith("ts") ? stripTypeScriptTypes(text, { mode: "strip" }) : text);
  } catch {
    return undefined;
  }
}

async function liestEigenenPfad(baum) {
  const { VisitorKeys } = await import("espree");
  return alleKnoten({ ast: baum, visitorKeys: VisitorKeys }).some((knoten) => (knoten.type === "MetaProperty" && knoten.meta.name === "import") || (knoten.type === "Identifier" && EIGENER_PFAD.has(knoten.name)));
}

async function importendungenAngleichen(baum, datei, altFuer) {
  const { VisitorKeys } = await import("espree");
  for (const knoten of alleKnoten({ ast: baum, visitorKeys: VisitorKeys })) {
    const quelle = QUELLKNOTEN.has(knoten.type) ? knoten.source : undefined;
    if (quelle?.type !== "Literal" || typeof quelle.value !== "string" || !RELATIVE_QUELLE.test(quelle.value)) continue;
    const alt = altFuer.get(posix.join(posix.dirname(datei), quelle.value));
    if (alt === undefined) continue;
    quelle.value = quelle.value.replace(QUELLENENDUNG, extname(alt));
    quelle.raw = quelle.raw.replace(QUELLENENDUNG, extname(alt));
  }
}

function baumText(baum) {
  return JSON.stringify(baum, (schluessel, wert) => (POSITIONSFELDER.has(schluessel) ? undefined : typeof wert === "bigint" ? `${wert}n` : wert));
}

async function paarBefund({ alt, neu }, basis, altFuer) {
  const lesen = await baumLeser(alt);
  const baeume = [laufzeitBaum(alt, git(["show", `${basis}:${alt}`]), lesen), laufzeitBaum(neu, git(["show", `HEAD:${neu}`]), lesen)];
  if (baeume.includes(undefined)) return GRUND_SYNTAX;
  if ((await Promise.all(baeume.map(liestEigenenPfad))).includes(true)) return GRUND_PFAD;
  await importendungenAngleichen(baeume[1], neu, altFuer);
  return baumText(baeume[0]) === baumText(baeume[1]) ? undefined : GRUND_GEAENDERT;
}

async function umbenennungPruefen(basis) {
  const paare = umbenennungsPaare(basis);
  if (paare.length === 0) console.log("Keine Umbenennung .js→.ts.");
  const altFuer = new Map(paare.map(({ alt, neu }) => [neu, alt]));
  let gruen = true;
  for (const paar of paare) {
    const grund = await paarBefund(paar, basis, altFuer);
    console.log(grund === undefined ? `${paar.alt} → ${paar.neu}: nur Typen ergänzt, Laufzeitcode gleich.` : `${paar.alt} → ${paar.neu}: geändert (${grund}).`);
    gruen &&= grund === undefined;
  }
  return gruen;
}

const CI_DATEI = join(dirname(fileURLToPath(import.meta.url)), "../.github/workflows/ci.yml");
const GITLEAKS_FASSUNG = /^\s*GITLEAKS_VERSION:\s*(\S+)\s*$/m;

function gitleaksFassungErwartet() {
  try {
    return readFileSync(CI_DATEI, "utf8").match(GITLEAKS_FASSUNG)?.[1];
  } catch {
    return undefined;
  }
}

function gesamtaenderungAlsLoserCommit(basis) {
  return git(["-c", "user.name=pruefen", "-c", "user.email=pruefen@hermes.invalid", "commit-tree", "HEAD^{tree}", "-p", basis, "-m", "Gesamtänderung"]);
}

function gitleaksScan(basis) {
  const args = ["git", "--config", "gitleaks.toml", "--redact", "--no-banner", "--exit-code", "1", `--log-opts=${basis}..${gesamtaenderungAlsLoserCommit(basis)}`, "."];
  return lauf("gitleaks", args);
}

function gitleaksPruefen(basis) {
  const fassung = spawnSync("gitleaks", ["version"], { encoding: "utf8" });
  if (fassung.error !== undefined || fassung.status !== 0) {
    if (env.GITHUB_ACTIONS === "true") console.log("Gitleaks rot: gitleaks nicht installiert.");
    else console.log("Gitleaks übersprungen: gitleaks nicht installiert; die CI prüft es.");
    return env.GITHUB_ACTIONS !== "true";
  }
  const erwartet = gitleaksFassungErwartet();
  const gefunden = fassung.stdout.trim().replace(/^v/, "");
  if (erwartet === undefined || gefunden !== erwartet) {
    console.log(`Gitleaks rot: Fassung erwartet ${erwartet ?? "(GITLEAKS_VERSION in ci.yml fehlt)"}, gefunden ${gefunden}.`);
    return false;
  }
  return gitleaksScan(basis);
}

const SCHRITTE = {
  lint(basis) {
    const dateien = geaendert(basis).filter((pfad) => CODE.test(pfad));
    return dateien.length === 0 || lauf("npx", ["eslint", ...dateien]);
  },
  bestaende(basis) {
    const gewachsen = BESTAENDE.filter((bestand) => !bestand.nurSchranke && !feldFehlt(basis, bestand)).flatMap((bestand) => {
      const neu = gewachseneEintraege(bestandAuf(basis, bestand), bestandAuf(null, bestand));
      return neu.map((eintrag) => `${bestand.datei}: neu oder öfter eingefroren: ${eintrag}`);
    });
    for (const zeile of gewachsen) console.log(zeile);
    if (gewachsen.length > 0) console.log("Eingefrorene Bestände dürfen nur schrumpfen: Behebe den Befund, statt ihn einzufrieren.");
    else console.log(`Eingefrorene Bestände: kein Eintrag neu oder gewachsen (${BESTAENDE.length} Dateien).`);
    return gewachsen.length === 0;
  },
  typen: () => lauf("npx", ["tsc", "--noEmit"]) && lauf("npx", ["tsc", "--noEmit", "-p", "src/ui/widgets/tsconfig.json"]),
  architektur(basis, argv) {
    const stelle = argv.indexOf("--datei");
    const { neu, karte, bekannt, zusammenfassung } = architekturBefunde(basis, stelle === -1 ? undefined : argv[stelle + 1]);
    if (zusammenfassung !== undefined) console.log(zusammenfassung);
    for (const befund of karte) console.log(befund);
    for (const verstoss of neu) console.log(`Neuer Architekturverstoß: ${verstoss}`);
    console.log(`Architektur: ${neu.length} neue Verstöße gegen .dependency-cruiser.cjs (${bekannt} auf der Basis).`);
    return neu.length === 0 && karte.length === 0;
  },
  semgrep(basis) {
    const args = ["scan", ...SEMGREP_REGELN.flatMap((regel) => ["--config", regel]), "--baseline-commit", basis, "--error", "--metrics=off", "--quiet", "--json"];
    if (spawnSync("semgrep", ["--version"]).status !== 0) {
      console.log("Semgrep übersprungen: semgrep nicht installiert; die CI prüft es.");
      return true;
    }
    const lauf = spawnSync("semgrep", args, { encoding: "utf8", maxBuffer: SEMGREP_PUFFER });
    if (lauf.status !== 0 && lauf.status !== 1) {
      console.log(lauf.stderr);
      return false;
    }
    const { results } = JSON.parse(lauf.stdout);
    const befunde = env.SEMGREP_OHNE_AUSNAHMEN === "1" ? results : semgrepOhneAusnahme(results);
    for (const befund of befunde) console.log(`${befund.path}:${befund.start.line}: ${befund.check_id}: ${befund.extra.message}`);
    return befunde.length === 0;
  },
  gitleaks: gitleaksPruefen,
  tests(basis) {
    const aufrufe = wiederholungsAufrufe(wiederholungsTests(geaendert(basis)));
    if (aufrufe.length === 0) console.log("Tests: keine geänderte Testdatei; alle Tests prüft die CI.");
    return aufrufe.every((aufruf) => lauf("npm", ["test", "--", ...aufruf.dateien, "--", LOKALE_PROZESSE], { env: aufruf.umgebung }));
  },
  migrationen: migrationenPruefen,
  umbenennung: umbenennungPruefen,
  einstellungen: () => lauf("node", ["tools/pflicht-einstellungen.mjs"]),
  mutanten: mutantenVorschau,
};

export function wiederholungsTests(dateien) {
  return dateien.filter((pfad) => TESTDATEI.test(pfad) || WEB_TESTDATEI.test(pfad)).sort();
}

function wiederholungsAufrufe(dateien) {
  const aufrufe = [
    { dateien: dateien.filter((pfad) => TESTDATEI.test(pfad)), umgebung: env },
    { dateien: dateien.filter((pfad) => WEB_TESTDATEI.test(pfad)), umgebung: { ...env, ...WEB_TEST_UMGEBUNG } },
  ];
  return aufrufe.filter((aufruf) => aufruf.dateien.length > 0);
}

function wiederholungPruefen(basis) {
  const dateien = wiederholungsTests(geaendert(basis));
  if (dateien.length === 0) {
    console.log("Wiederholung: keine neue oder geänderte Testdatei.");
    return true;
  }
  const aufrufe = wiederholungsAufrufe(dateien);
  console.log(`Wiederholung: ${dateien.length} Testdateien`);
  if (!aufrufe.every((aufruf) => lauf("npm", ["test", "--", ...aufruf.dateien, "--", WIEDERHOLUNG_PROZESSE], { env: aufruf.umgebung }))) {
    console.log("Wiederholung rot: Ist der Test immer rot, stell ihn lokal nach: Starte Postgres und setze HERMES_TEST_POSTGRES_URL auf seine Adresse (README.md, Abschnitt 3d). Ist er mit demselben Code mal rot und mal grün, wackelt er. Behebe in beiden Fällen die Ursache.");
    return false;
  }
  console.log(`Wiederholung: ${dateien.length} Testdateien grün.`);
  return true;
}

async function rotePruefschritte(namen, basis) {
  const rot = [];
  for (const name of namen) {
    console.log(`\n# ${name}`);
    if (!(await SCHRITTE[name](basis, process.argv))) rot.push(name);
  }
  return rot;
}

async function main() {
  pruefeTiefe("tools/pruefen.mjs");
  const [, , gewuenscht] = process.argv;
  const mutation = { "widget-browser": () => widgetBrowserAusgeben(process.argv), mutation: () => mutationTeil(process.argv), wiederholung: () => wiederholungPruefen(basisAus(process.argv)) }[gewuenscht];
  if (mutation !== undefined) {
    if (!(await mutation())) process.exitCode = EXIT_ROT;
    return;
  }
  if (gewuenscht === "betroffen") {
    const dateien = process.argv.slice(ERSTE_DATEI);
    console.log(JSON.stringify(betroffeneTests(dateien), null, JSON_EINZUG));
    return;
  }
  if (env.GITHUB_ACTIONS !== "true") await nimmPruefsperre();
  const basis = basisAus(process.argv);
  const namen = gewuenscht && Object.hasOwn(SCHRITTE, gewuenscht) ? [gewuenscht] : LOKALE_SCHRITTE;
  const rot = await rotePruefschritte(namen, basis);
  console.log(rot.length === 0 ? "\nAlles grün." : `\nRot: ${rot.join(", ")}`);
  if (rot.length > 0) process.exitCode = EXIT_ROT;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
