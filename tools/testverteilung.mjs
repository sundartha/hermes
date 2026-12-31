import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import process, { env } from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { SZENARIO_ORDNER, TESTDATEI } from "./pruefen.mjs";
import { TESTNAME, testAuswahl } from "./test-auswahl.mjs";
import { standGegen } from "./website-auswahl.mjs";

export const TEILE = 40;
const KLEINSTE_DAUER = 1;
const HAELFTE = 2;
const DAUER_DATEI = /^dauer(?:-\d+)?\.json$/;
const PRUEFEN = fileURLToPath(new URL("./pruefen.mjs", import.meta.url));
const AUSGABE_PUFFER = 67108864;
const OBERSTE_EBENE = 0;

function median(werte) {
  const sortiert = [...werte].sort((links, rechts) => links - rechts);
  const mitte = (sortiert.length - 1) / HAELFTE;
  return (sortiert[Math.floor(mitte)] + sortiert[Math.ceil(mitte)]) / HAELFTE;
}

function endeBeiAlphabetischemStart(dateien, dauer, gleichzeitig) {
  const plaetze = Array.from({ length: gleichzeitig }, () => 0);
  for (const datei of [...dateien].sort()) plaetze[plaetze.indexOf(Math.min(...plaetze))] += dauer(datei);
  return Math.max(...plaetze);
}

function dauerJeDatei(bestand, dauern) {
  const gemessen = bestand.filter((datei) => Number.isFinite(dauern[datei])).map((datei) => dauern[datei]);
  const ersatz = gemessen.length === 0 ? KLEINSTE_DAUER : median(gemessen);
  return (datei) => Math.max(KLEINSTE_DAUER, Number.isFinite(dauern[datei]) ? dauern[datei] : ersatz);
}

export function teileFuerAuswahl(dateien, dauern, { bestand, teile }) {
  const dauer = dauerJeDatei(bestand, dauern);
  const arbeit = (liste) => liste.reduce((summe, datei) => summe + dauer(datei), 0);
  return Math.min(teile, dateien.length, Math.ceil((teile * arbeit(dateien)) / arbeit(bestand)));
}

export function verteile(dateien, dauern, { teile, gleichzeitig, bestand = dateien }) {
  const dauer = dauerJeDatei(bestand, dauern);
  const faecher = Array.from({ length: Math.min(teile, dateien.length) }, () => ({ summe: 0, dateien: [] }));
  for (const datei of [...dateien].sort((links, rechts) => dauer(rechts) - dauer(links) || links.localeCompare(rechts))) {
    const moeglich = faecher.map((fach) => ({ fach, ende: endeBeiAlphabetischemStart([...fach.dateien, datei], dauer, gleichzeitig) }));
    const { fach } = moeglich.reduce((bisher, wahl) => ((wahl.ende - bisher.ende || wahl.fach.summe - bisher.fach.summe) < 0 ? wahl : bisher));
    fach.dateien.push(datei);
    fach.summe += dauer(datei);
  }
  return faecher.map((fach) => fach.dateien);
}

function dauerDateien(pfad) {
  if (!statSync(pfad).isDirectory()) return [pfad];
  return readdirSync(pfad, { recursive: true }).filter((name) => DAUER_DATEI.test(basename(name))).map((name) => join(pfad, name));
}

function warne(meldung) {
  console.error(`::warning::Testverteilung: ${meldung}`);
}

function gelesen(lies, ersatz) {
  try {
    return lies();
  } catch (fehler) {
    warne(`Dauern nicht lesbar (${fehler.message})`);
    return ersatz;
  }
}

function dauernAus(pfad) {
  const dateien = gelesen(() => dauerDateien(pfad), []);
  return Object.assign({}, ...dateien.map((datei) => gelesen(() => JSON.parse(readFileSync(datei, "utf8")), {})));
}

function ausgabeVon(befehl, argumente) {
  return execFileSync(befehl, argumente, { encoding: "utf8", maxBuffer: AUSGABE_PUFFER });
}

function testListeAusMuster(muster) {
  const pfade = muster.map((eintrag) => `:(glob)${eintrag}`);
  return ausgabeVon("git", ["ls-files", "-z", "--", ...pfade]).split("\0").filter((pfad) => TESTNAME.test(pfad));
}

export function testListe() {
  const muster = (env.TESTDATEIEN_MUSTER ?? "").split(/\s+/).filter(Boolean);
  if (muster.length > 0) return testListeAusMuster(muster);
  const browser = new Set(JSON.parse(ausgabeVon(process.execPath, [PRUEFEN, "widget-browser", "--alle"])).dateien);
  return ausgabeVon("git", ["ls-files", "test"]).split("\n").filter((pfad) => TESTDATEI.test(pfad) && !browser.has(pfad) && !pfad.startsWith(SZENARIO_ORDNER));
}

function erreichteTests(liste, basis) {
  const { alle, dateien } = testAuswahl(standGegen(basis));
  if (alle) return liste;
  const erreicht = new Set(dateien);
  return liste.filter((datei) => erreicht.has(datei));
}

function alsAusgaben(verteilung, auswahl) {
  const nummern = [...verteilung.keys()].map((index) => index + 1);
  return `teile=${JSON.stringify(nummern)}\nanzahl=${nummern.length}\nverteilung=${JSON.stringify(verteilung)}\nauswahl=${auswahl}\n`;
}

function verteilen(argumente) {
  const { values, positionals } = parseArgs({ args: argumente, allowPositionals: true, options: { ausgabe: { type: "string" }, basis: { type: "string" }, dauern: { type: "string" }, gleichzeitig: { type: "string", default: "1" }, teile: { type: "string", default: String(TEILE) } } });
  const liste = positionals.length > 0 ? positionals : testListe();
  if (liste.length === 0) {
    console.error("Keine Testdatei gefunden.");
    process.exitCode = 1;
    return;
  }
  const dauern = values.dauern === undefined ? {} : dauernAus(values.dauern);
  if (values.dauern !== undefined && !liste.some((datei) => Number.isFinite(dauern[datei]))) warne("keine Dauer für die Testdateien vorhanden, jede Datei zählt gleich");
  const dateien = values.basis === undefined ? liste : erreichteTests(liste, values.basis);
  const hoechstens = Number(values.teile);
  const teile = values.basis === undefined ? hoechstens : teileFuerAuswahl(dateien, dauern, { bestand: liste, teile: hoechstens });
  const verteilung = verteile(dateien, dauern, { teile, gleichzeitig: Number(values.gleichzeitig), bestand: liste });
  if (values.ausgabe === undefined) console.log(JSON.stringify(verteilung));
  else appendFileSync(values.ausgabe, alsAusgaben(verteilung, dateien.length < liste.length));
}

function main() {
  const [, , befehl, ...argumente] = process.argv;
  if (befehl === "liste") console.log(testListe().join("\n"));
  else if (befehl === "verteilen") verteilen(argumente);
  else {
    console.error("Nutzung: node tools/testverteilung.mjs <liste | verteilen [--basis <Rev, gegen den die Änderung die Testdateien auswählt>] [--dauern <Datei oder Ordner>] [--teile <Anzahl>] [--gleichzeitig <Dateien je Teil, die zugleich laufen>] [--ausgabe <Datei für GITHUB_OUTPUT>] [<Testdatei> ...]>");
    process.exitCode = 1;
  }
}

export default async function* dauerReporter(quelle) {
  const dauern = {};
  for await (const { type, data } of quelle) {
    if ((type === "test:pass" || type === "test:fail") && data.nesting === OBERSTE_EBENE && data.file !== undefined) {
      const datei = relative(process.cwd(), data.file);
      dauern[datei] = (dauern[datei] ?? 0) + Math.max(0, data.details?.duration_ms ?? 0);
    }
  }
  yield JSON.stringify(dauern);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
