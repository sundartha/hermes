import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const AUSGENOMMEN = "Ignored";
const PROTOKOLL = { isDebugEnabled: () => false, debug() {}, info() {}, warn: console.warn };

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
