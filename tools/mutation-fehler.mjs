import { execFileSync } from "node:child_process";
import { constants, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const AUSGENOMMEN = "Ignored";
const PROTOKOLL = { isDebugEnabled: () => false, debug() {}, info() {}, warn: console.warn };
const UMBRUCH = /\r\n|[\n\r\u2028\u2029]/g;
const ERSATZ_BRAUCHT_KLAMMERN = new Set(["LogicalOperator", "BooleanLiteral", "UnaryOperator"]);
const VIELLEICHT_ZEILENKOMMENTAR_AM_ENDE = /\/\/.*$/;
const KLAMMERN_AM_ANFANG = /^(?:\s*\()*/;
const GIT = ".git";
const PAKETE = ["node_modules", "apps/web/node_modules"];
const KOPIEREN = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };
const GROSSE_AUSGABE = 268_435_456;

const alsStelle = ({ von, bis }) => ({ start: { line: von - 1, column: 0 }, end: { line: bis - 1, column: Number.MAX_SAFE_INTEGER } });
const abEins = ({ line, column }) => ({ line: line + 1, column: column + 1 });

export async function fehlerliste(bereiche, ignorierer) {
  const { Instrumenter } = await import("@stryker-mutator/instrumenter");
  const quellen = [...Map.groupBy(bereiche, ({ datei }) => datei)].map(([datei, eigene]) => ({ datei, name: resolve(datei), content: readFileSync(datei, "utf8"), mutate: eigene.map(alsStelle) }));
  const { mutants } = await new Instrumenter(PROTOKOLL).instrument(quellen, { plugins: null, excludedMutations: [], ignorers: ignorierer });
  const gezaehlt = mutants.filter(({ status }) => status !== AUSGENOMMEN);
  return quellen.map(({ datei, name, content }) => [datei, {
    source: content,
    mutants: gezaehlt.filter(({ fileName }) => fileName === name).map(({ id, mutatorName, replacement, location }) => ({ id, mutatorName, replacement, location: { start: abEins(location.start), end: abEins(location.end) } })),
  }]);
}

export function offsetIn(text, { line, column }) {
  const anfaenge = [0, ...[...text.matchAll(UMBRUCH)].map(({ index, 0: umbruch }) => index + umbruch.length)];
  return anfaenge[line - 1] + column - 1;
}

export function originalAn(text, { location }) {
  return text.slice(offsetIn(text, location.start), offsetIn(text, location.end));
}

function klammernAmAnfang(text) {
  const [anfang] = KLAMMERN_AM_ANFANG.exec(text);
  return anfang.replaceAll(/\s/g, "").length;
}

function brauchtKlammern(original, { mutatorName, replacement }) {
  if (mutatorName === "MethodExpression") return klammernAmAnfang(original) > klammernAmAnfang(replacement);
  return ERSATZ_BRAUCHT_KLAMMERN.has(mutatorName);
}

export function fehlerEinsetzen(text, fehler) {
  const { replacement, location } = fehler;
  const abgeschlossen = VIELLEICHT_ZEILENKOMMENTAR_AM_ENDE.test(replacement) ? `${replacement}\n` : replacement;
  const ersatz = brauchtKlammern(originalAn(text, fehler), fehler) ? `(${abgeschlossen})` : abgeschlossen;
  return text.slice(0, offsetIn(text, location.start)) + ersatz + text.slice(offsetIn(text, location.end));
}

export function merkmalsText(text, { location }, nachbarzeilen = 0) {
  return text.split(UMBRUCH).slice(Math.max(0, location.start.line - 1 - nachbarzeilen), location.end.line + nachbarzeilen).join("\n");
}

function verknuepfen(pfad, ziel) {
  symlinkSync(resolve(pfad), join(ziel, pfad));
}

function paketeUebernehmen(pfad, ziel) {
  mkdirSync(dirname(join(ziel, pfad)), { recursive: true });
  if (lstatSync(pfad).isSymbolicLink()) verknuepfen(pfad, ziel);
  else cpSync(pfad, join(ziel, pfad), KOPIEREN);
}

export function kopieAnlegen(ziel) {
  const liste = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  for (const pfad of liste.split("\0").filter((name) => name !== "" && !PAKETE.includes(name) && existsSync(name))) cpSync(pfad, join(ziel, pfad), KOPIEREN);
  verknuepfen(GIT, ziel);
  for (const pfad of PAKETE.filter((name) => existsSync(name))) paketeUebernehmen(pfad, ziel);
  return ziel;
}
