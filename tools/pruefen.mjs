import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { dirname, extname, join, posix, relative, resolve } from "node:path";
import process, { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { bausteinBefunde } from "./bausteine.mjs";
import { alleKnoten, festerText } from "./eslint-rules/knoten.js";
import { beendeRestlaeufe, starteLauf } from "./mutation-laeufe.mjs";
import { pruefeTiefe } from "./schwerlauf/sperre.mjs";
import { testschutzUrteilLokal } from "./testschutz.mjs";

const REMOTES = ["hermes/master", "upstream/master", "origin/master"];
const CODE = /\.(?:[cm]?js|ts)$/;
const TESTDATEI = /^test\/.*\.test\.[cm]?[jt]s$/;
const WEB_TESTDATEI = /^apps\/web\/test\/.*\.test\.js$/;
const WIDGET_LADER = ["test/gemeinsam/ausgelieferte-widgets.js", "test/gemeinsam/hilfe-7235-widgets.js"];
const AUSGELIEFERT = /^src\/ui\//;
const WIDGET_RAHMEN = "test/gemeinsam/widget-im-rahmen.js";
const WIDGET_TRAEGER = [".github/actions/chromium/", ".github/workflows/ci.yml", "tools/pruefen.mjs", "test/testbaenke-run.mjs"];
const BROWSERSUCHE = /findChrome|CHROME_BIN/;
const OHNE_LOKALE_SPERRE = 20;
const LOKALE_SCHRITTE = ["lint", "bestaende", "typen", "architektur", "katalog", "testschutz", "tests", "mutanten"];
const LOKALE_PROZESSE = "--test-concurrency=2";
const WIEDERHOLUNGEN = 10;
const WIEDERHOLUNG_PROZESSE = "--test-concurrency=4";
const WIEDERHOLUNG_SEKUNDEN_JE_DATEI = 10;
const SEKUNDEN_JE_MINUTE = 60;
const WIEDERHOLUNG_PUFFER_MINUTEN = 5;
const WIEDERHOLUNG_MINDESTFRIST_MINUTEN = 15;
const WEB_TEST_UMGEBUNG = { PUBLIC_GATEWAY_URL: "https://gateway.example" };
export const SEMGREP_REGELN = ["p/javascript", "p/typescript", "p/nodejsscan", "p/expressjs"];
const SEMGREP_PUFFER = 268435456;
export const SEMGREP_AUSNAHME = {
  datei: "src/tts/directive-synth.ts",
  regel: "ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack",
  zeile: "token === null",
  grund: "token === null vergleicht mit dem Rückgabewert null bei Fristablauf von ergebnisOderNull, kein Geheimnis",
};
export const BESTAENDE = [
  { datei: "eslint-suppressions.json" },
  { datei: "tools/bausteine.json", feld: "altlast" },
  { datei: "tools/basis/lieferkette-ausnahmen.json" },
  ...["fester-importpfad", "keine-speicher-attrappe", "quelltext-als-text", "zeitglieder-bestand", "echte-wartezeiten"].map((name) => ({ datei: `tools/basis/${name}.json` })),
  { datei: "tools/basis/selbstpruefung.json", nurSchranke: true },
  ...["befunde", "uhrBestand", "uhrQuellenBestand", "uhrTestsBestand"].map((feld) => ({ datei: "tools/basis/selbstpruefung.json", feld })),
  { datei: "tools/basis/wackel-muster.json", ohneZahl: Number.POSITIVE_INFINITY },
];
const MIGRATIONEN = "src/db/migrations";
const MIGRATE_DATEI = "src/db/migrate.js";
const MIGRATIONSNAME = /["'](\d{4}_[a-z0-9_]+\.sql)["']/g;
const SQUAWK_AUSSCHLUSS = /squawk-ignore/i;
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
const WERKZEUGE = dirname(dirname(fileURLToPath(import.meta.url)));
const DEPCRUISE = "node_modules/.bin/depcruise";
const ARCHITEKTUR_ORDNER = ["src", "test"];
const BAUSTEINKARTE = "tools/bausteine.json";
const EXIT_ROT = 1;
const EXIT_UNLESBAR = 2;
const GROSSE_AUSGABE = 268_435_456;
const ERSTE_DATEI = 3;
const JSON_EINZUG = 2;
const NUMMER_STELLEN = 4;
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
const MUTANT = "__STRYKER_ACTIVE_MUTANT__";
const MUTATION_PLAN = "MUTATION_PLAN";
const MUTANT_OHNE_PROCESS = [
  'import fs from "node:fs";',
  'import { syncBuiltinESMExports } from "node:module";',
  'const anker = "(g.__stryker__ = {})";',
  'const ersatz = "(g.__stryker__ = { activeMutant: " + JSON.stringify(process.env.__STRYKER_ACTIVE_MUTANT__) + " })";',
  "const lesen = fs.readFileSync;",
  "fs.readFileSync = function (...args) {",
  "  const inhalt = lesen.apply(this, args);",
  '  return typeof inhalt === "string" ? inhalt.replaceAll(anker, ersatz) : inhalt;',
  "};",
  "syncBuiltinESMExports();",
].join("\n");
const MUTANT_VORLADEN = `--import=data:text/javascript,${encodeURIComponent(MUTANT_OHNE_PROCESS)}`;
const MUTATION_PARALLEL = 4;
const MUTANTEN_JE_TEIL = 2;
const MUTANT_TESTS_HOECHSTENS = 300;
const MUTANT_ZEITANTEIL = 0.5;
const TEILE_HOECHSTENS = 20;
const ZAEHLEN = "MUTANTEN_ZAEHLEN";
const ABDECKUNG = "MUTATION_ABDECKUNG";
const WERKZEUG_STEUERUNG = [MUTANT, MUTATION_PLAN, ZAEHLEN, ABDECKUNG, "TEIL", "TEILE"];
const SEKUNDE_MS = 1000;
const MINUTE_MS = 60_000;
const SPERRDATEI = "/tmp/hermes-pruefen.lock";
const SPERRE_VERMERK = "HERMES_PRUEFEN_SPERRE";
const SPERRE_WARTEN_MIN = 30;
const SPERRE_TAKT_MS = 500;
const EXIT_SIGNAL = 128;
const SIGNALE = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
const FRIST_MINUTEN = 45;
const MUTATION_FRIST_MS = FRIST_MINUTEN * MINUTE_MS;
const ROTPROBE_FRIST_MINUTEN = 10;
const ROTPROBE_FRIST_MS = ROTPROBE_FRIST_MINUTEN * MINUTE_MS;
const MUTANT_FRIST_MINUTEN = 25;
const MUTANT_FRIST_MS = MUTANT_FRIST_MINUTEN * MINUTE_MS;
const MUTANT_TESTDATEI_FRIST_MINUTEN = 3;
const MUTANT_TESTDATEI_FRIST_MS = MUTANT_TESTDATEI_FRIST_MINUTEN * MINUTE_MS;
const LANGSAME_TESTDATEI_SEKUNDEN = 60;
const LANGSAME_TESTDATEI_MS = LANGSAME_TESTDATEI_SEKUNDEN * SEKUNDE_MS;
const ABDECKUNG_TEIL = /^\d+\.json$/;
const DAUER_TEIL = /^dauer-\d+\.json$/;
const KONTROLLLAEUFE = 2;
const BASIS_ROT_ZEILEN = 40;
const BASIS_ROT_ZEICHEN = 4000;
const SCHUTZ = /stryMutAct_\w+\("(\d+)"\)/g;
const BEGRUENDUNG_MINDESTENS = 20;
const KEIN_FEHLERFALL_MINDESTENS = 40;
const FEHLERFALL_PFADE = ["src/elevenlabs/", "src/telephony/", "src/conversation/", "src/routes/voice.ts", "src/store/instanz-besitz.js", "src/store/zustand/"];
const MUTATION_ANZEIGE = 80;
const GETOETET = "getötet";
const EINBETTUNG = /new URL\(\s*["'`](\.{1,2}\/[\w./-]+\.m?js)["'`]\s*,\s*import\.meta\.url\s*\)/g;
const STRYKER_AUFRUF = /\bstry\w+(?:\([^()]*\))?|(["'`])\1/g;
const MERKMAL = /["'`]([^"'`\n]{4,})["'`]|\b([A-Za-z_$][\w$]{5,})\b/g;
const TS_ENDUNG = /(?<=\w)\.ts(?!\w)/g;
const TESTORDNER_UMZUG = /(?<![\w/.-])test\/[\w-]+\/([\w-]+\.\w+)(?![\w/])/g;
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NEUE_DATEI = "+++ b/";
const BEGRUENDET = /`([^`\s]+:\d+\/\d+)`[^\S\n]*[:–—-]?(.*)/g;
const GETOETET_VON = /`([^`\s]+:\d+\/(\d+))`[^\S\n]+wird getötet von[^\S\n]+`([^`\s]+\.test\.[cm]?[jt]s)`/g;
const LEERER_LAUF = "Leerer Lauf: keine Mutanten auf geänderten Zeilen unter src/, nichts geprüft.";
const MUTATION_AUSWEG = "Rot: Jeder nicht getötete Mutant braucht einen Test, der ihn tötet; nur ein überlebender kann stattdessen unter „## Überlebende Mutanten“ im PR-Text eine Zeile mit seinem Schlüssel in Backticks und dem Grund, warum er äquivalent ist, bekommen. Danach diesen Job neu starten.";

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
  return befunde.filter((befund) => befund.path !== SEMGREP_AUSNAHME.datei || befund.check_id !== SEMGREP_AUSNAHME.regel || !zeileDesBefunds(befund, lies).includes(SEMGREP_AUSNAHME.zeile));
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

function migrationsBefunde(dateien) {
  const falscheEndung = dateien.filter((pfad) => !SQUAWK_ENDUNG.test(pfad)).map((pfad) => `${pfad}: keine .sql-Datei, Squawk würde sie nie prüfen`);
  const ausschluss = dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad) && SQUAWK_AUSSCHLUSS.test(readFileSync(pfad, "utf8")));
  return [...falscheEndung, ...ausschluss.map((pfad) => `${pfad}: squawk-ignore schaltet eine Squawk-Regel ab; das ist eine Lockerung und braucht die Freigabe von Antonio`)];
}

function squawkLaeuft(dateien) {
  const programm = join(WERKZEUGE, "node_modules/.bin/squawk");
  if (!existsSync(programm)) {
    console.log("Squawk fehlt: erst npm ci ausführen.");
    return false;
  }
  return lauf(programm, ["-c", join(WERKZEUGE, "tools/basis/squawk.toml"), "--reporter", "gcc", ...dateien]);
}

function migrationsNamenAusListe(text) {
  return [...text.matchAll(MIGRATIONSNAME)].map((treffer) => treffer[1]);
}

function migrationsNamenImOrdner() {
  return existsSync(MIGRATIONEN) ? readdirSync(MIGRATIONEN).filter((name) => SQUAWK_ENDUNG.test(name)) : null;
}

function nummernBefunde(namen) {
  const nummern = namen.map((name) => Number(name.slice(0, NUMMER_STELLEN)));
  const doppelt = nummern.filter((nummer, stelle) => nummern.indexOf(nummer) !== stelle).map((nummer) => `Nummer ${String(nummer).padStart(NUMMER_STELLEN, "0")} kommt doppelt vor`);
  const fehlend = Array.from({ length: Math.max(0, ...nummern) }, (leer, stelle) => stelle + 1).filter((nummer) => !nummern.includes(nummer));
  return [...doppelt, ...fehlend.map((nummer) => `Nummer ${String(nummer).padStart(NUMMER_STELLEN, "0")} fehlt in der Nummerierung ab 0001`)];
}

function abgleichBefunde(liste, ordner) {
  if (liste.length === 0) return [`${MIGRATE_DATEI}: enthält keinen Migrationsnamen`];
  const ordnerBefund = ordner === null ? [`${MIGRATIONEN}: Ordner fehlt`] : [];
  const imOrdner = ordner ?? [];
  const ohneListe = imOrdner.filter((name) => !liste.includes(name)).map((name) => `${name}: liegt im Ordner, steht aber nicht in ${MIGRATE_DATEI}`);
  const ohneDatei = liste.filter((name) => !imOrdner.includes(name)).map((name) => `${name}: steht in ${MIGRATE_DATEI}, aber die Datei fehlt im Ordner`);
  return [...ordnerBefund, ...ohneListe, ...ohneDatei, ...nummernBefunde(liste)];
}

function migrationenAbgleich() {
  if (!existsSync(MIGRATE_DATEI)) {
    console.log("Migrationen: kein src/db/migrate.js, kein Abgleich.");
    return true;
  }
  const befunde = abgleichBefunde(migrationsNamenAusListe(readFileSync(MIGRATE_DATEI, "utf8")), migrationsNamenImOrdner());
  for (const befund of befunde) console.log(befund);
  return befunde.length === 0;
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
  const abgleichGruen = migrationenAbgleich();
  const dateien = geaenderteMigrationen(basis);
  if (dateien.length === 0) {
    console.log("Migrationen: keine geänderte Migration.");
    return abgleichGruen;
  }
  const befunde = migrationsBefunde(dateien);
  for (const befund of befunde) console.log(befund);
  const squawk = squawkLaeuft(dateien.filter((pfad) => SQUAWK_ENDUNG.test(pfad)));
  return abgleichGruen && befunde.length === 0 && squawk;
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
  const { zuordnung, javascript, eingaenge, richtung, altlast, zusammenfassung } = bausteinBefunde(graph.modules);
  return { befunde: [...zuordnung, ...javascript, ...eingaenge, ...richtung, ...altlast], zusammenfassung };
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

function mitWidgetLader(nutzer, dateien) {
  for (const pfad of dateien.filter((datei) => AUSGELIEFERT.test(datei))) nutzer.set(pfad, [...(nutzer.get(pfad) ?? []), ...WIDGET_LADER]);
  return nutzer;
}

export function betroffeneTests(dateien) {
  const tiefen = testTiefen(dateien, mitWidgetLader(graph(), dateien));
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
  return new Set(ohneTs.flatMap((text) => teilersetzungen(text, TESTORDNER_UMZUG, (fund) => `test/${fund[1]}`)));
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
  "src/route-policy.js": REASON_FELD,
  "src/billing/cost-ledger-map.ts": PREISQUELLE_FELD,
  "src/billing/kostenarten.ts": PREISQUELLE_FELD,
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

function einbettungen() {
  return git(["ls-files", "src"]).split("\n").filter((datei) => CODE.test(datei)).flatMap((pfad) =>
    [...readFileSync(pfad, "utf8").matchAll(EINBETTUNG)].map(([, verweis]) => ({ pfad, ziel: join(dirname(pfad), verweis) })));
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

function widgetBrowserDateien() {
  if (!existsSync(WIDGET_RAHMEN)) throw new Error(`${WIDGET_RAHMEN} fehlt: die Widget-Browsertests laufen sonst still ohne festes Chromium.`);
  const dateien = betroffeneTests([WIDGET_RAHMEN]).alle;
  if (dateien.length === 0) throw new Error(`Keine Testdatei lädt ${WIDGET_RAHMEN}: die Liste der Widget-Browserdateien ist leer.`);
  const eigene = git(["ls-files", "--cached", "--others", "--exclude-standard", "test"]).split("\n").filter((pfad) => CODE.test(pfad) && pfad !== WIDGET_RAHMEN && existsSync(pfad) && sucheBrowserSelbst(pfad));
  if (eigene.length > 0) throw new Error(`Diese Dateien suchen selbst einen Browser statt ${WIDGET_RAHMEN} zu nutzen: ${eigene.join(", ")}`);
  return dateien;
}

function widgetBrowser(basis) {
  const dateien = widgetBrowserDateien();
  const geaenderte = git(["diff", "--name-only", basis]).split("\n").filter(Boolean);
  const gleiche = (pfad) => dateien.includes(pfad) || pfad === WIDGET_RAHMEN || WIDGET_TRAEGER.some((traeger) => pfad.startsWith(traeger));
  const erreicht = betroffeneTests(geaenderte.filter((pfad) => existsSync(pfad))).alle.some((pfad) => dateien.includes(pfad));
  return { dateien, betroffen: erreicht || geaenderte.some(gleiche) };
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
  const { dateien, betroffen } = widgetBrowser(basis);
  return betroffen ? tests : tests.filter((pfad) => !dateien.includes(pfad));
}

function mutationTests(basis) {
  const geaendert = new Set(git(["diff", "--name-only", "--diff-filter=AMR", basis, "--", "test"]).split("\n"));
  const tests = ohneWidgetBrowser(git(["ls-files", "test"]).split("\n").filter((pfad) => TESTDATEI.test(pfad)).sort(), basis);
  return { tests, geaendert: tests.filter((pfad) => geaendert.has(pfad)) };
}

export function mutantReihenfolge({ tests, geaendert = [], dauer = {} }, zeile) {
  const langsam = (pfad) => (dauer[pfad] ?? 0) >= LANGSAME_TESTDATEI_MS;
  const merkmale = [...new Set([...zeile.replaceAll(STRYKER_AUFRUF, "").matchAll(MERKMAL)].map(([, text, name]) => text ?? name))];
  const treffer = new Map(tests.map((pfad) => [pfad, existsSync(pfad) ? readFileSync(pfad, "utf8") : ""]).map(([pfad, text]) => [pfad, merkmale.filter((merkmal) => text.includes(merkmal)).length]));
  return [...tests].sort((links, rechts) => Number(geaendert.includes(rechts)) - Number(geaendert.includes(links)) || Number(langsam(links)) - Number(langsam(rechts)) || treffer.get(rechts) - treffer.get(links) || links.localeCompare(rechts));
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
  return { auswahl, kandidaten: rang.length, ...(auswahl.length < rang.length && { gekuerzt: { geprueft: auswahl.length, kandidaten: rang.length } }) };
}

function ohneWerkzeugSteuerung(quelle) {
  return Object.fromEntries(Object.entries(quelle).filter(([name]) => !WERKZEUG_STEUERUNG.includes(name)));
}

function mitAusgabeDatei(mitAusgabe, ablauf) {
  if (!mitAusgabe) return ablauf("ignore").then((gruen) => ({ gruen }));
  const ordner = mkdtempSync(join(tmpdir(), "ausgabe-"));
  const pfad = join(ordner, "ausgabe.txt");
  const kennung = openSync(pfad, "w");
  return ablauf(["ignore", kennung, kennung]).then((gruen) => {
    closeSync(kennung);
    return { gruen, ausgabe: gruen ? "" : readFileSync(pfad, "utf8") };
  }).finally(() => rmSync(ordner, { recursive: true, force: true }));
}

async function testdateiGruen(datei, { mitMutant, fristMs, mitAusgabe } = {}, lauf) {
  const { laeufe, abdeckung, gestartet, aktiv } = lauf;
  gestartet.push(datei);
  const eintrag = { datei, start: Date.now() };
  aktiv.add(eintrag);
  const umgebung = { ...ohneWerkzeugSteuerung(env), NODE_ENV: "test", NODE_V8_COVERAGE: abdeckung, [MUTANT]: mitMutant ? env[MUTANT] : undefined, ...(mitMutant && { NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} ${MUTANT_VORLADEN}`.trim() }) };
  const ergebnis = await mitAusgabeDatei(mitAusgabe, (stdio) => starteLauf(["test/testbaenke-run.mjs", "regression", datei], { env: umgebung, stdio, fristMs }, laeufe)).finally(() => aktiv.delete(eintrag));
  return { ...ergebnis, zeitueberschritten: !ergebnis.gruen && fristMs !== undefined && Date.now() - eintrag.start >= fristMs };
}

export function schutzOrte(dateien) {
  const orte = dateien.flatMap((datei) => [...readFileSync(datei, "utf8").matchAll(SCHUTZ)].map(({ 1: id, index }) => [id, { datei: realpathSync(datei), offset: index }]));
  return Object.fromEntries(orte.reverse());
}

export function ausgefuehrteMutanten(prozesse, orte) {
  const luecke = (offset) => ({ ranges }) => ranges.some(({ count, startOffset, endOffset }) => count === 0 && startOffset <= offset && offset < endOffset);
  return Object.entries(orte)
    .filter(([, { datei, offset }]) => prozesse.some((skripte) => skripte.some(({ url, functions }) => url.replace(/[?#].*$/, "") === pathToFileURL(datei).href && !functions.some(luecke(offset)))))
    .map(([id]) => id);
}

function prozessAbdeckung(ordner, datei, meldungen) {
  const gelesen = readdirSync(ordner).map((name) => readFileSync(join(ordner, name), "utf8"));
  try {
    return gelesen.map((inhalt) => JSON.parse(inhalt).result);
  } catch (fehler) {
    if (!(fehler instanceof SyntaxError)) throw fehler;
    appendFileSync(meldungen, `${datei}: Abdeckung unlesbar (${fehler.message}), ungefiltert\n`);
    return null;
  }
}

async function abdeckungMessen(plan) {
  const orte = schutzOrte(plan.dateien);
  const eingebettet = Object.keys(orte).filter((id) => relative(process.cwd(), orte[id].datei) in plan.eingebettete);
  const offen = plan.tests.filter((datei, index) => index % teilAnzahl() === teilNummer());
  const abdeckung = {};
  const dauer = {};
  const lauf = { laeufe: new Set(), gestartet: [], aktiv: new Set() };
  const stand = { frist: false };
  const fristErreicht = () => {
    stand.frist = true;
    for (const { datei, start } of lauf.aktiv) console.error(`${datei} ${Math.round((Date.now() - start) / SEKUNDE_MS)} s`);
    beendeRestlaeufe(lauf.laeufe);
  };
  const messen = async () => {
    for (let datei = offen.shift(); datei !== undefined && !stand.frist; datei = offen.shift()) {
      const ordner = join(mkdtempSync(join(tmpdir(), "abdeckung-")), "v8");
      const start = Date.now();
      const { gruen, zeitueberschritten } = await testdateiGruen(datei, { mitMutant: false, fristMs: plan.testdateiFrist ?? MUTANT_TESTDATEI_FRIST_MS }, { ...lauf, abdeckung: ordner });
      dauer[datei] = Date.now() - start;
      if (zeitueberschritten) console.error(`${datei} ${Math.round((Date.now() - start) / SEKUNDE_MS)} s`);
      const prozesse = gruen && existsSync(ordner) ? prozessAbdeckung(ordner, datei, plan.meldungen) : null;
      abdeckung[datei] = prozesse && [...new Set([...ausgefuehrteMutanten(prozesse, orte), ...eingebettet])];
      rmSync(dirname(ordner), { recursive: true, force: true });
    }
  };
  const fristUhr = setTimeout(fristErreicht, Math.max(0, (plan.frist ?? Date.now() + MUTATION_FRIST_MS) - Date.now()));
  await Promise.all(Array.from({ length: MUTATION_PARALLEL }, messen));
  clearTimeout(fristUhr);
  if (stand.frist) return false;
  mkdirSync(env[ABDECKUNG], { recursive: true });
  writeFileSync(join(env[ABDECKUNG], `${teilNummer()}.json`), JSON.stringify(abdeckung));
  writeFileSync(join(env[ABDECKUNG], `dauer-${teilNummer()}.json`), JSON.stringify(dauer));
  return true;
}

const abdeckungDateien = (muster) => (existsSync(env[ABDECKUNG] ?? "") ? readdirSync(env[ABDECKUNG]).filter((name) => muster.test(name)).map((name) => JSON.parse(readFileSync(join(env[ABDECKUNG], name), "utf8"))) : []);
const abdeckungLaden = () => Object.assign({}, ...abdeckungDateien(ABDECKUNG_TEIL));
const dauerLaden = () => Object.assign({}, ...abdeckungDateien(DAUER_TEIL));

function mutantenZeile({ datei, offset }) {
  const text = `${readFileSync(datei, "utf8")}\n`;
  const rumpf = /^stryMutAct_\w+\("[^"]*"\)\)\s*\{\s*\}\s*else\s*(?=\{)/.exec(text.slice(offset));
  let tiefe = 0;
  const schluss = rumpf && [...text.matchAll(/[{}]/g)].find(({ 0: klammer, index }) => index >= offset + rumpf[0].length && (tiefe += klammer === "{" ? 1 : -1) === 0);
  return text.slice(text.lastIndexOf("\n", offset) + 1, schluss ? schluss.index + 1 : text.indexOf("\n", offset));
}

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

async function mutantGegenTests(plan) {
  const start = Date.now();
  const basisRot = new Set(existsSync(plan.basisRot) ? JSON.parse(readFileSync(plan.basisRot, "utf8")) : []);
  const ort = schutzOrte(plan.dateien)[env[MUTANT]];
  const kandidat = (datei) => !basisRot.has(datei) && (plan.abdeckung[datei] ?? [env[MUTANT]]).includes(env[MUTANT]);
  const { auswahl: offen, gekuerzt } = mutantKandidaten({ ...plan, tests: plan.tests.filter(kandidat), zeitMs: MUTANT_FRIST_MS * MUTATION_PARALLEL * MUTANT_ZEITANTEIL }, ort === undefined ? "" : mutantenZeile(ort), MUTANT_TESTS_HOECHSTENS);
  const ausgeschlossen = [];
  const basisRotAusgabe = {};
  const stand = { test: null, frist: false, liefNoch: [] };
  const lauf = { laeufe: new Set(), gestartet: [], aktiv: new Set() };
  const ende = Math.min(plan.frist, start + MUTANT_FRIST_MS);
  const testdateiFristMs = plan.testdateiFrist ?? MUTANT_TESTDATEI_FRIST_MS;
  const beendet = () => stand.test !== null || stand.frist;
  const fristErreicht = () => {
    if (beendet()) return;
    stand.frist = true;
    stand.liefNoch = [...lauf.aktiv].map(({ datei, start }) => ({ datei, sekunden: Math.round((Date.now() - start) / SEKUNDE_MS) }));
    beendeRestlaeufe(lauf.laeufe);
  };
  const mitMutantEinTimeoutUnterLastBestaetigen = async (datei) => {
    if (beendet() || (await testdateiGruen(datei, { mitMutant: true, fristMs: testdateiFristMs }, lauf)).gruen || beendet()) return;
    stand.test = datei;
    beendeRestlaeufe(lauf.laeufe);
  };
  const pruefe = async (datei) => {
    if (beendet()) return;
    const ersterLauf = await testdateiGruen(datei, { mitMutant: true, fristMs: testdateiFristMs }, lauf);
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
  await Promise.all(Array.from({ length: MUTATION_PARALLEL }, arbeiter));
  clearTimeout(fristUhr);
  writeFileSync(plan.basisRot, JSON.stringify([...basisRot]));
  const urteil = stand.test === null ? { ergebnis: stand.frist ? "nicht geprüft (Frist)" : "überlebt", ...(stand.liefNoch.length > 0 && { liefNoch: stand.liefNoch }), ...(!stand.frist && gekuerzt !== undefined && { gekuerzt }) } : { ergebnis: GETOETET, test: stand.test };
  return { ...urteil, ...ausgeschlossenFelder(ausgeschlossen, basisRotAusgabe), dauer: Math.round((Date.now() - start) / SEKUNDE_MS), laeufe: lauf.gestartet.length };
}

const teilNummer = () => Number(env.TEIL ?? 0);
const teilAnzahl = () => Number(env.TEILE ?? 1);
const eigenerMutant = (id) => Number(id) % teilAnzahl() === teilNummer();

async function mutantPruefen() {
  if (env[MUTANT] === undefined) {
    if (env[ZAEHLEN] !== undefined && env[ABDECKUNG] !== undefined) return abdeckungMessen(JSON.parse(readFileSync(env[MUTATION_PLAN], "utf8")));
    return true;
  }
  if (env[ZAEHLEN] !== undefined) return true;
  if (!eigenerMutant(env[MUTANT])) return false;
  const plan = JSON.parse(readFileSync(env[MUTATION_PLAN], "utf8"));
  const ergebnis = await mutantGegenTests(plan);
  appendFileSync(plan.protokoll, `${JSON.stringify({ id: env[MUTANT], ...ergebnis })}\n`);
  return ergebnis.ergebnis !== GETOETET;
}

function eigeneMutanten(bericht, protokoll) {
  const zeilen = existsSync(protokoll) ? readFileSync(protokoll, "utf8").trim().split("\n") : [];
  const ergebnisse = new Map(zeilen.map((zeile) => JSON.parse(zeile)).map(({ id, ...ergebnis }) => [id, ergebnis]));
  const alle = Object.entries(JSON.parse(readFileSync(bericht, "utf8")).files).flatMap(([datei, { mutants }]) => mutants.map((mutant) => ({ datei, ...mutant })));
  return alle.filter(({ id }) => eigenerMutant(id)).map(({ id, datei, mutatorName, replacement, location }) => ({
    schluessel: `${relative(process.cwd(), datei)}:${location.start.line}/${id}`,
    mutation: `${mutatorName}: ${replacement ?? ""}`.replaceAll(/\s+/g, " ").replaceAll(/[|`]/g, "'").slice(0, MUTATION_ANZEIGE),
    ...(ergebnisse.get(id) ?? { ergebnis: "ohne Ergebnis" }),
  }));
}

function mutantenZeilen(bericht) {
  const dateien = Object.entries(JSON.parse(readFileSync(bericht, "utf8")).files);
  const je = dateien.map(([datei, { mutants }]) => ({ datei: relative(process.cwd(), datei), mutants }));
  const zeilen = je.flatMap(({ datei, mutants }) => mutants.map(({ location, mutatorName }) => `${datei}:${location?.start?.line ?? "?"} ${mutatorName ?? "?"}`));
  const proDatei = je.filter(({ mutants }) => mutants.length > 0).map(({ datei, mutants }) => `${datei}: ${mutants.length} Mutanten`);
  return { anzahl: je.reduce((summe, { mutants }) => summe + mutants.length, 0), zeilen: [...zeilen, ...proDatei] };
}

function zaehlungAusgeben(bericht) {
  const { anzahl, zeilen } = bericht === null ? { anzahl: 0, zeilen: [] } : mutantenZeilen(bericht);
  const teile = Math.min(TEILE_HOECHSTENS, Math.max(1, Math.ceil(anzahl / MUTANTEN_JE_TEIL)));
  for (const zeile of zeilen) console.log(zeile);
  console.log(`${anzahl} Mutanten, ${teile} Teile`);
  return teile;
}

function teileSchreiben(bericht) {
  const teile = zaehlungAusgeben(bericht);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `teile=${JSON.stringify(Array.from({ length: teile }, (leer, index) => index + 1))}\n`);
  return true;
}

const STATUS_PFAD = 3;
const srcStatus = () => execFileSync("git", ["status", "--porcelain", "--untracked-files=all", "--", "src"], { encoding: "utf8" }).split("\n").filter((zeile) => zeile !== "");

function srcMomentaufnahme(dateien) {
  return { status: srcStatus(), inhalte: new Map(dateien.map((datei) => [datei, readFileSync(datei, "utf8")])) };
}

function srcZuruecksetzen(vorher, dateien) {
  const geaendert = dateien.filter((datei) => readFileSync(datei, "utf8") !== vorher.inhalte.get(datei));
  for (const datei of geaendert) writeFileSync(datei, vorher.inhalte.get(datei));
  const neu = srcStatus().filter((zeile) => !vorher.status.includes(zeile));
  for (const zeile of neu) {
    const pfad = zeile.slice(STATUS_PFAD);
    if (zeile.startsWith("??")) rmSync(pfad, { force: true });
    else execFileSync("git", ["checkout", "--", pfad]);
  }
  return [...geaendert, ...neu.map((zeile) => zeile.slice(STATUS_PFAD))];
}

export function strykerKonfiguration(mutate, bericht) {
  return { testRunner: "command", commandRunner: { command: "node tools/pruefen.mjs mutant" }, inPlace: true, disableTypeChecks: false, concurrency: 1, coverageAnalysis: "off", timeoutMS: MUTATION_FRIST_MS, dryRunTimeoutMinutes: FRIST_MINUTEN, mutate, reporters: ["json"], jsonReporter: { fileName: bericht }, logLevel: "warn" };
}

function mutationVorbereiten(basis, bereiche) {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-"));
  const [planDatei, bericht, konfiguration, protokoll, meldungen] = ["plan.json", "bericht.json", "stryker.json", "protokoll.jsonl", "meldungen.txt"].map((name) => join(ordner, name));
  const dateien = [...new Set(bereiche.map(({ datei }) => datei))];
  const plan = { frist: Date.now() + MUTATION_FRIST_MS, testdateiFrist: MUTANT_TESTDATEI_FRIST_MS, ...mutationTests(basis), protokoll, meldungen, basisRot: join(ordner, "basis-rot.json"), dateien, abdeckung: abdeckungLaden(), dauer: dauerLaden(), eingebettete: Object.fromEntries(einbettungen().map(({ ziel }) => [ziel, true])) };
  writeFileSync(planDatei, JSON.stringify(plan));
  const mutate = bereiche.map(({ datei, von, bis }) => `${datei}:${von}-${bis}`);
  writeFileSync(konfiguration, JSON.stringify(strykerKonfiguration(mutate, bericht)));
  console.log(`${mutate.join(" ")}: ${Object.keys(plan.abdeckung).length} von ${plan.tests.length} Testdateien mit Abdeckung, zuerst die im PR geänderten: ${plan.geaendert.join(" ")}`);
  return { planDatei, bericht, konfiguration, protokoll, meldungen, dateien };
}

function strykerLaufen(vorbereitet, umgebung) {
  const gelaufen = lauf("npx", ["stryker", "run", vorbereitet.konfiguration], { env: { ...umgebung, [MUTATION_PLAN]: vorbereitet.planDatei } });
  if (existsSync(vorbereitet.meldungen)) process.stdout.write(readFileSync(vorbereitet.meldungen, "utf8"));
  return gelaufen;
}

function mutationTeil(argv) {
  const zaehlen = argv.includes("--zaehlen");
  const basis = basisAus(argv);
  const bereiche = geaenderteBereiche(basis);
  if (bereiche.length === 0) return zaehlen ? teileSchreiben(null) : mutationUrteil([], 0);
  const vorbereitet = mutationVorbereiten(basis, bereiche);
  const start = Date.now();
  if (!strykerLaufen(vorbereitet, { ...env, ...(zaehlen && { [ZAEHLEN]: "1" }) })) return false;
  if (zaehlen) return teileSchreiben(vorbereitet.bericht);
  const mutanten = eigeneMutanten(vorbereitet.bericht, vorbereitet.protokoll);
  for (const mutant of mutanten) console.log([`${mutant.schluessel} ${mutant.mutation} → ${mutant.ergebnis} ${mutant.test ?? ""}${mutant.dauer === undefined ? "" : ` (${mutant.dauer} s, ${mutant.laeufe} Läufe)`}`, ...basisRotZeilen(mutant)].join("\n"));
  return mutationUrteil(mutanten, (Date.now() - start) / MINUTE_MS);
}

function mutantenVorschau(argv) {
  const basis = basisAus(argv);
  const bereiche = geaenderteBereiche(basis);
  if (bereiche.length === 0) return zaehlungAusgeben(null) > 0;
  const vorbereitet = mutationVorbereiten(basis, bereiche);
  const vorher = srcMomentaufnahme(vorbereitet.dateien);
  const gelaufen = strykerLaufen(vorbereitet, { ...ohneWerkzeugSteuerung(env), [ZAEHLEN]: "1" });
  const zurueckgelassen = srcZuruecksetzen(vorher, vorbereitet.dateien);
  if (zurueckgelassen.length > 0) console.log(`Stryker hat Dateien unter src/ verändert (zurückgesetzt): ${zurueckgelassen.join(" ")}`);
  if (!gelaufen) console.log("Stryker ist gescheitert.");
  if (gelaufen) zaehlungAusgeben(vorbereitet.bericht);
  return gelaufen && zurueckgelassen.length === 0;
}

function ueberlebendeAbschnitt(prText) {
  return (prText ?? "").split(/^## /m).find((teil) => teil.startsWith("Überlebende Mutanten")) ?? "";
}

export function gruenAufMaster(prText) {
  return [...ueberlebendeAbschnitt(prText).matchAll(GETOETET_VON)].map(([, schluessel, id, datei]) => ({ schluessel, id, datei }));
}

const quelldatei = (schluessel) => schluessel.slice(0, schluessel.lastIndexOf(":"));

function meintenSie(schluessel, mutanten) {
  const gueltig = mutanten.filter((mutant) => mutant.ergebnis === GETOETET && quelldatei(mutant.schluessel) === quelldatei(schluessel));
  return gueltig.length === 0 ? "" : ` Meinten Sie ${gueltig.map((mutant) => `\`${mutant.schluessel}\` (getötet von \`${mutant.test}\`)`).join(", ")}?`;
}

export function mutationUrteil(mutanten, minuten) {
  const abschnitt = ueberlebendeAbschnitt(env.PR_TEXT);
  const genannt = gruenAufMaster(env.PR_TEXT);
  const gruen = (env.ROTPROBE_GRUEN ?? "").split(/\s+/).filter(Boolean);
  const ohneEintrag = gruen.filter((datei) => !genannt.some((eintrag) => eintrag.datei === datei)).map((datei) => ({ schluessel: "ohne Eintrag", datei }));
  const unbelegt = [...ohneEintrag, ...genannt.filter(({ schluessel, id, datei }) => eigenerMutant(id) && !mutanten.some((mutant) => mutant.schluessel === schluessel && mutant.ergebnis === GETOETET && mutant.test === datei))];
  const begruendet = new Map([...abschnitt.matchAll(BEGRUENDET)].map(([, schluessel, grund]) => [schluessel, grund.trim()]).filter(([, grund]) => grund.length >= BEGRUENDUNG_MINDESTENS));
  const lebend = mutanten.filter(({ ergebnis }) => ergebnis !== GETOETET);
  const grund = ({ schluessel, ergebnis }) => (ergebnis === "überlebt" ? begruendet.get(schluessel) : undefined);
  const offen = lebend.filter((mutant) => !grund(mutant));
  const tabelle = lebend.map((mutant) => `| \`${mutant.schluessel}\` | \`${mutant.mutation}\` | ${mutant.ergebnis}${mutant.gekuerzt === undefined ? "" : ` (${mutant.gekuerzt.geprueft} von ${mutant.gekuerzt.kandidaten} Tests)`}${mutant.liefNoch === undefined ? "" : `, lief noch: ${mutant.liefNoch.map(({ datei, sekunden }) => `${datei} ${sekunden} s`).join(", ")}`} | ${grund(mutant)?.slice(0, MUTATION_ANZEIGE) ?? "–"} |`);
  const zaehlung = mutanten.length === 0 ? LEERER_LAUF : `${mutanten.length - lebend.length} von ${mutanten.length} Mutanten getötet, ${offen.length} von ${lebend.length} übrigen ohne Begründung, ${minuten.toFixed(1)} min.`;
  const kopf = `### Mutation ${teilNummer() + 1}/${teilAnzahl()} auf den geänderten Zeilen unter src/\n\n${zaehlung}\n`;
  const unbelegtZeilen = unbelegt.map(({ schluessel, datei }) => `Rot: \`${datei}\` ist auf master grün; ${schluessel === "ohne Eintrag" ? "der PR-Text nennt sie nicht unter „## Überlebende Mutanten“" : `der PR-Text nennt \`${schluessel}\`, die Mutation tötet ihn aber nicht mit genau diesem Test`}.${schluessel === "ohne Eintrag" ? "" : meintenSie(schluessel, mutanten)}`);
  const text = [kopf, ...unbelegtZeilen, ...(tabelle.length > 0 ? ["| Mutant | Mutation | Ergebnis | Begründung im PR-Text |", "|---|---|---|---|", ...tabelle, ""] : []), ...(offen.length > 0 ? [MUTATION_AUSWEG] : [])].join("\n");
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  return offen.length === 0 && unbelegt.length === 0;
}

export function fehlerfallPflicht(geaenderte, neueTests, prText) {
  const betroffen = geaenderte.filter((datei) => FEHLERFALL_PFADE.some((pfad) => datei.startsWith(pfad)));
  if (betroffen.length === 0 || neueTests.some((datei) => TESTDATEI.test(datei))) return [];
  const abschnitt = (prText ?? "").split(/^## /m).find((teil) => teil.startsWith("Kein Fehlerfall")) ?? "";
  if (abschnitt.slice(abschnitt.indexOf("\n") + 1).trim().length >= KEIN_FEHLERFALL_MINDESTENS) return [];
  return [`Rot: ${betroffen.join(", ")} ändert Anrufweg, Vorspann, ElevenLabs, Telnyx oder Instanz-Zustand ohne neue Testdatei. Pflicht: ein Test, der den Fehlerfall nachstellt und auf master rot ist; bei reinem Umbau stattdessen im PR-Text der Abschnitt „## Kein Fehlerfall“ mit einer Begründung von mindestens ${KEIN_FEHLERFALL_MINDESTENS} Zeichen.`];
}

function fehlerfallPruefen(basis, prText) {
  const meldungen = fehlerfallPflicht(git(["diff", "--no-renames", "--name-only", basis, "--", "src"]).split("\n"), git(["diff", "--name-only", "--diff-filter=A", basis, "--", "test"]).split("\n"), prText);
  for (const meldung of meldungen) console.log(meldung);
  return meldungen.length === 0;
}

function prTextLesen(argv) {
  try {
    const { body } = JSON.parse(readFileSync(argv[ERSTE_DATEI], "utf8"));
    return typeof body === "string" ? body : undefined;
  } catch {
    return undefined;
  }
}

function protokollLesen(arbeitsbaum) {
  const pfad = join(arbeitsbaum, ".pruefung", "regression.log");
  return existsSync(pfad) ? readFileSync(pfad, "utf8") : "";
}

function nurUebersprungen(ausgabe) {
  const zahl = (name) => Number(new RegExp(`^(?:#|ℹ) ${name} (\\d+)$`, "m").exec(ausgabe)?.[1] ?? 0);
  return zahl("skipped") > 0 && zahl("pass") === 0;
}

function brauchtDatenbank(datei) {
  return /\bpostgresVorhanden\b/.test(readFileSync(datei, "utf8"));
}

function gruenAufBasis(basis, hinzugekommen) {
  const ordner = mkdtempSync(join(tmpdir(), "rotprobe-vorab-"));
  const arbeitsbaum = join(ordner, "basis");
  git(["worktree", "add", "--detach", arbeitsbaum, basis]);
  try {
    for (const datei of hinzugekommen) {
      mkdirSync(join(arbeitsbaum, dirname(datei)), { recursive: true });
      writeFileSync(join(arbeitsbaum, datei), readFileSync(datei));
    }
    if (existsSync("node_modules") && !existsSync(join(arbeitsbaum, "node_modules"))) symlinkSync(resolve("node_modules"), join(arbeitsbaum, "node_modules"));
    const gruen = [];
    const nichtPruefbar = [];
    for (const datei of hinzugekommen.filter((name) => TESTDATEI.test(name))) {
      const lauf = spawnSync("npm", ["test", "--", datei], { cwd: arbeitsbaum, encoding: "utf8", timeout: ROTPROBE_FRIST_MS, killSignal: "SIGKILL" });
      if (lauf.status !== 0) continue;
      (brauchtDatenbank(datei) || nurUebersprungen(lauf.stdout + protokollLesen(arbeitsbaum)) ? nichtPruefbar : gruen).push(datei);
    }
    return { gruen, nichtPruefbar };
  } finally {
    git(["worktree", "remove", "--force", arbeitsbaum]);
    rmSync(ordner, { recursive: true, force: true });
  }
}

function prTextVorab(argv) {
  const prText = prTextLesen(argv);
  if (prText === undefined) return EXIT_UNLESBAR;
  const basis = basisAus(argv);
  if (!fehlerfallPruefen(basis, prText)) return EXIT_ROT;
  const hinzugekommen = git(["diff", "--name-only", "--diff-filter=A", basis, "--", "test"]).split("\n");
  if (!hinzugekommen.some((datei) => TESTDATEI.test(datei)) || git(["diff", "--name-only", basis, "--", "src"]) === "") {
    console.log("Keine neue Testdatei zusammen mit einer Änderung unter src/: nichts zu prüfen.");
    return 0;
  }
  const genannt = gruenAufMaster(prText).map(({ datei }) => datei);
  const { gruen, nichtPruefbar } = gruenAufBasis(basis, hinzugekommen);
  for (const datei of nichtPruefbar) console.log(`${datei}: nicht prüfbar ohne Datenbank, die CI-Rotprobe entscheidet`);
  const fehlend = gruen.filter((datei) => !genannt.includes(datei));
  for (const datei of fehlend) console.log(`${datei} ist auf master grün; der PR-Text nennt sie nicht unter „## Überlebende Mutanten“. Eintrag: \`src/datei.js:zeile/id\` wird getötet von \`${datei}\``);
  return fehlend.length === 0 ? 0 : EXIT_ROT;
}

function rotprobeAusnahmenAusgeben() {
  for (const { datei } of gruenAufMaster(env.PR_TEXT)) console.log(datei);
  return true;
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

export async function nimmPruefsperre({ datei = SPERRDATEI, warteMs = SPERRE_WARTEN_MIN * MINUTE_MS, taktMs = SPERRE_TAKT_MS } = {}) {
  if (haeltElternlauf(datei)) return () => {};
  await sperreAbwarten({ datei, warteMs, taktMs });
  env[SPERRE_VERMERK] = String(process.pid);
  const frei = () => {
    if (sperrHalter(datei) === process.pid) rmSync(datei, { force: true });
  };
  process.on("exit", frei);
  for (const [signal, nummer] of Object.entries(SIGNALE)) process.on(signal, () => process.exit(EXIT_SIGNAL + nummer));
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

function gitleaksScan(basis) {
  const args = ["git", "--config", "gitleaks.toml", "--redact", "--no-banner", "--exit-code", "1", `--log-opts=${basis}..HEAD`, "."];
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

const JSON_AUSWEG = "gegen Postgres schreiben (starteHermesAufPglite in test/pg-helpers.js)";

function gitStatus(args, optionen = {}) {
  const lauf = spawnSync("git", args, { maxBuffer: GROSSE_AUSGABE, ...optionen });
  if (lauf.error !== undefined || lauf.status !== 0) throw new Error(`${lauf.error?.message ?? ""}${lauf.stderr ?? ""}`.trim());
  return lauf.stdout;
}

function basisTestdateien(basis) {
  const pfade = gitStatus(["ls-tree", "-r", "-z", "--full-tree", "--name-only", basis, "--", "test"]).toString("utf8").split("\0").filter(Boolean);
  const dateien = new Map();
  if (pfade.length === 0) return dateien;
  const ausgabe = gitStatus(["cat-file", "--batch"], { input: `${pfade.map((pfad) => `${basis}:${pfad}`).join("\n")}\n` });
  let stelle = 0;
  for (const pfad of pfade) {
    const kopfEnde = ausgabe.indexOf("\n", stelle);
    const [, art, groesse] = ausgabe.subarray(stelle, kopfEnde).toString("utf8").split(" ");
    if (art !== "blob") throw new Error(`${basis}:${pfad} nicht lesbar`);
    const anfang = kopfEnde + 1;
    dateien.set(pfad, ausgabe.subarray(anfang, anfang + Number(groesse)).toString("utf8"));
    stelle = anfang + Number(groesse) + 1;
  }
  return dateien;
}

const UMBENENNUNG_FELDER = 3;
const UMBENENNUNG_FELDER_LETZTES = 2;

function umbenennungenGegen(basis) {
  const felder = gitStatus(["diff", "-M", "-z", "--name-status", "--diff-filter=R", basis, "--", "test"]).toString("utf8").split("\0").filter(Boolean);
  const alteNamen = new Map();
  for (let stelle = 0; stelle + UMBENENNUNG_FELDER_LETZTES < felder.length && felder[stelle].startsWith("R"); stelle += UMBENENNUNG_FELDER) {
    alteNamen.set(felder[stelle + UMBENENNUNG_FELDER_LETZTES], felder[stelle + 1]);
  }
  return alteNamen;
}

export async function neueJsonNutzer(basis) {
  let kopfHatTest;
  let dateienBasis;
  let umbenannt;
  try {
    gitStatus(["rev-parse", "--verify", "--quiet", `${basis}^{commit}`]);
    kopfHatTest = existsSync(join(process.cwd(), "test"));
    dateienBasis = basisTestdateien(basis);
    umbenannt = kopfHatTest ? umbenennungenGegen(basis) : new Map();
  } catch (fehler) {
    return [`JSON-Speicher: Basis ${basis} nicht lesbar${fehler.message === "" ? "" : ` (${fehler.message})`}`];
  }
  if (!kopfHatTest) return [];
  const { jsonNutzer, testBestand } = await import(new URL("../test/gemeinsam/json-speicher-nutzung.js", import.meta.url));
  const alteNutzer = dateienBasis.size === 0 ? [] : jsonNutzer(dateienBasis);
  const dateienKopf = testBestand(process.cwd());
  return jsonNutzer(dateienKopf)
    .filter((pfad) => !alteNutzer.includes(pfad) && !alteNutzer.includes(umbenannt.get(pfad)))
    .map((pfad) => `${pfad} nutzt den JSON-Speicher und ist auf der Basis kein Nutzer; ${JSON_AUSWEG}`);
}

const SCHRITTE = {
  lint(basis) {
    const dateien = geaendert(basis).filter((pfad) => CODE.test(pfad));
    return dateien.length === 0 || lauf("npx", ["eslint", ...dateien]);
  },
  async bestaende(basis) {
    const gewachsen = BESTAENDE.filter((bestand) => !bestand.nurSchranke && !feldFehlt(basis, bestand)).flatMap((bestand) => {
      const neu = gewachseneEintraege(bestandAuf(basis, bestand), bestandAuf(null, bestand));
      return neu.map((eintrag) => `${bestand.datei}: neu oder öfter eingefroren: ${eintrag}`);
    });
    gewachsen.push(...await neueJsonNutzer(basis));
    for (const zeile of gewachsen) console.log(zeile);
    if (gewachsen.length > 0) console.log("Eingefrorene Bestände dürfen nur schrumpfen: Behebe den Befund, statt ihn einzufrieren.");
    else console.log(`Eingefrorene Bestände: kein Eintrag neu oder gewachsen (${BESTAENDE.length} Dateien).`);
    return gewachsen.length === 0;
  },
  typen: () => lauf("npx", ["tsc", "--noEmit"]),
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
    const befunde = semgrepOhneAusnahme(results);
    for (const befund of befunde) console.log(`${befund.path}:${befund.start.line}: ${befund.check_id}: ${befund.extra.message}`);
    return befunde.length === 0;
  },
  gitleaks: gitleaksPruefen,
  tests(basis) {
    const { direkt, alle } = betroffeneTests(geaendert(basis));
    const auswahl = direkt.slice(0, OHNE_LOKALE_SPERRE);
    console.log(`${alle.length - auswahl.length} weitere betroffene Tests laufen nur in der CI.`);
    return auswahl.length === 0 || lauf("npm", ["test", "--", ...auswahl, "--", LOKALE_PROZESSE]);
  },
  migrationen: migrationenPruefen,
  umbenennung: umbenennungPruefen,
  katalog: () => lauf("node", ["tools/katalog-pruefen.mjs"]),
  mutanten: (basis, argv) => mutantenVorschau(argv),
  testschutz(basis) {
    const { text, rot } = testschutzUrteilLokal(basis);
    console.log(text);
    return !rot;
  },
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
  for (let nr = 1; nr <= WIEDERHOLUNGEN; nr += 1) {
    console.log(`Wiederholung ${nr}/${WIEDERHOLUNGEN}: ${dateien.length} Testdateien`);
    if (!aufrufe.every((aufruf) => lauf("npm", ["test", "--", ...aufruf.dateien, "--", WIEDERHOLUNG_PROZESSE], { env: aufruf.umgebung }))) {
      console.log(`Wiederholung ${nr}/${WIEDERHOLUNGEN} rot: Ein Test, der mit demselben Code mal rot und mal grün ist, wackelt. Behebe die Ursache, nicht die Frist.`);
      return false;
    }
  }
  console.log(`Wiederholung: ${dateien.length} Testdateien ${WIEDERHOLUNGEN} mal hintereinander grün.`);
  return true;
}

export function wiederholungFrist(basis) {
  const dateien = wiederholungsTests(geaendert(basis));
  const sekunden = dateien.length * WIEDERHOLUNG_SEKUNDEN_JE_DATEI * WIEDERHOLUNGEN;
  const minuten = Math.max(WIEDERHOLUNG_MINDESTFRIST_MINUTEN, Math.ceil(sekunden / SEKUNDEN_JE_MINUTE) + WIEDERHOLUNG_PUFFER_MINUTEN);
  console.log(String(minuten));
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
  const mutation = { "widget-browser": () => widgetBrowserAusgeben(process.argv), mutant: mutantPruefen, mutation: () => mutationTeil(process.argv), "rotprobe-ausnahmen": rotprobeAusnahmenAusgeben, wiederholung: () => wiederholungPruefen(basisAus(process.argv)), "wiederholung-frist": () => wiederholungFrist(basisAus(process.argv)), "fehlerfall-pflicht": () => fehlerfallPruefen(basisAus(process.argv), env.PR_TEXT) }[gewuenscht];
  if (mutation !== undefined) {
    if (!(await mutation())) process.exitCode = EXIT_ROT;
    return;
  }
  if (gewuenscht === "pr-text") {
    process.exitCode = prTextVorab(process.argv);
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

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
