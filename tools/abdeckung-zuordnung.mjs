import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const OHNE_ANHANG = /[?#].*$/;
const PROZESS_IM_NAMEN = /^coverage-(\d+)-/;
const GROSSE_AUSGABE = 67_108_864;

export const TESTDATEI_MERKER = "TESTABDECKUNG_TESTDATEI";
export const ARBEITSORDNER_VARIABLE = "TESTABDECKUNG_ARBEIT";
export const testordner = (arbeit, datei) => join(arbeit, "test", encodeURIComponent(datei));
export const prozessordner = (arbeit) => join(arbeit, "prozess");
export const gemeinsamerOrdner = (arbeit) => join(arbeit, "v8");

const imNullBereich = (anfang) => ({ ranges }) => ranges.some(({ count, startOffset, endOffset }) => count === 0 && startOffset < anfang && anfang < endOffset);

export function ausgefuehrteStellen(prozesse, stellen) {
  return Object.entries(stellen)
    .filter(([, { datei, offset }]) => {
      const adresse = pathToFileURL(datei).href;
      return prozesse.some((skripte) => skripte.some(({ url, functions }) => url.replace(OHNE_ANHANG, "") === adresse && !functions.some(imNullBereich(offset))));
    })
    .map(([kennung]) => kennung);
}

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: GROSSE_AUSGABE }).trim();

const jsonDateien = (ordner) => (existsSync(ordner) ? readdirSync(ordner).filter((name) => name.endsWith(".json")).map((name) => join(ordner, name)) : []);

function prozessDateien(arbeit, datei) {
  const marken = existsSync(prozessordner(arbeit)) ? readdirSync(prozessordner(arbeit)) : [];
  const eigene = new Set(marken.filter((pid) => readFileSync(join(prozessordner(arbeit), pid), "utf8") === datei));
  const gemeinsam = jsonDateien(gemeinsamerOrdner(arbeit)).filter((pfad) => eigene.has(PROZESS_IM_NAMEN.exec(pfad.slice(pfad.lastIndexOf("/") + 1))?.[1]));
  return [...jsonDateien(testordner(arbeit, datei)), ...gemeinsam];
}

function nullBereiche(skript) {
  return skript.functions.flatMap(({ ranges }) => ranges.filter(({ count }) => count === 0).map(({ startOffset, endOffset }) => [startOffset, endOffset]));
}

function messung(pfade, adressen) {
  const gemessen = {};
  for (const pfad of pfade) {
    for (const skript of JSON.parse(readFileSync(pfad, "utf8")).result) {
      const quelle = adressen.get(skript.url.replace(OHNE_ANHANG, ""));
      if (quelle !== undefined) (gemessen[quelle] ??= []).push(nullBereiche(skript));
    }
  }
  return gemessen;
}

function testMessung({ arbeit, datei, adressen, melden }) {
  const pfade = prozessDateien(arbeit, datei);
  if (pfade.length === 0) return null;
  try {
    return messung(pfade, adressen);
  } catch (fehler) {
    melden(`${datei}: Abdeckung unlesbar (${fehler.message}), ungefiltert`);
    return null;
  }
}

export function abdeckungVerdichten({ arbeit, ergebnisse, basis, ziel, melden = console.error }) {
  const geaendert = git(["diff", "--name-only", "--diff-filter=ACMR", basis, "--", "src"]).split("\n").filter((name) => name !== "");
  const adressen = new Map(geaendert.map((name) => [pathToFileURL(realpathSync(name)).href, name]));
  const quellen = Object.fromEntries(geaendert.map((name) => [name, git(["hash-object", name])]));
  const tests = Object.fromEntries(Object.entries(ergebnisse).map(([datei, gruen]) => [datei, gruen ? testMessung({ arbeit, datei, adressen, melden }) : null]));
  writeFileSync(ziel, JSON.stringify({ quellen, tests }));
}

function stellenJeQuelle(stellen) {
  const jeQuelle = {};
  for (const [kennung, stelle] of Object.entries(stellen)) (jeQuelle[stelle.quelle] ??= {})[kennung] = stelle;
  return jeQuelle;
}

export function abdeckungZuordnen({ dateien, stellen, blobs, eingebettet = [], melden = console.error }) {
  const quellen = Object.assign({}, ...dateien.map((datei) => datei.quellen));
  const jeQuelle = stellenJeQuelle(stellen);
  const ungefiltert = new Set(eingebettet);
  for (const [quelle, kennungen] of Object.entries(jeQuelle)) {
    if (quellen[quelle] === blobs[quelle]) continue;
    melden(`${quelle}: Abdeckung zu anderem Stand gemessen, ungefiltert`);
    for (const kennung of Object.keys(kennungen)) ungefiltert.add(kennung);
  }
  const tests = Object.assign({}, ...dateien.map((datei) => datei.tests));
  return Object.fromEntries(Object.entries(tests).map(([datei, bereiche]) => [datei, bereiche === null ? null : zuordnen(bereiche, jeQuelle, ungefiltert)]));
}

function zuordnen(bereiche, jeQuelle, ungefiltert) {
  const gelaufen = Object.entries(jeQuelle).flatMap(([quelle, stellen]) => {
    if (bereiche[quelle] === undefined) return [];
    const [{ datei }] = Object.values(stellen);
    const adresse = pathToFileURL(datei).href;
    const prozesse = [bereiche[quelle].map((liste) => ({ url: adresse, functions: [{ ranges: liste.map(([startOffset, endOffset]) => ({ count: 0, startOffset, endOffset })) }] }))];
    return ausgefuehrteStellen(prozesse, stellen);
  });
  return [...new Set([...gelaufen, ...ungefiltert])];
}
