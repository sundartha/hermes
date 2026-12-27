import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const AUSGENOMMEN = "Ignored";
const PROTOKOLL = { isDebugEnabled: () => false, debug() {}, info() {}, warn: console.warn };
const UMBRUCH = /\r\n|[\n\r\u2028\u2029]/g;
const ERSATZ_BRAUCHT_KLAMMERN = new Set(["LogicalOperator", "MethodExpression", "BooleanLiteral"]);
const VERKNUEPFT = [".git", "node_modules", "apps/web/node_modules"];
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

export function fehlerEinsetzen(text, { mutatorName, replacement, location }) {
  const ersatz = ERSATZ_BRAUCHT_KLAMMERN.has(mutatorName) ? `(${replacement})` : replacement;
  return text.slice(0, offsetIn(text, location.start)) + ersatz + text.slice(offsetIn(text, location.end));
}

export function merkmalsText(text, { location }) {
  return text.split(UMBRUCH).slice(location.start.line - 1, location.end.line).join("\n");
}

export function kopieAnlegen(ziel) {
  const liste = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  for (const pfad of liste.split("\0").filter((name) => name !== "" && !VERKNUEPFT.includes(name) && existsSync(name))) cpSync(pfad, join(ziel, pfad), { recursive: true, verbatimSymlinks: true });
  for (const pfad of VERKNUEPFT.filter((name) => existsSync(name))) {
    mkdirSync(dirname(join(ziel, pfad)), { recursive: true });
    symlinkSync(resolve(pfad), join(ziel, pfad));
  }
  return ziel;
}
