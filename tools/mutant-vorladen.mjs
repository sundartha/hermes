import { registerHooks } from "node:module";
import { env } from "node:process";

const REPO = new URL(import.meta.url).searchParams.get("repo");
const ERSATZ = "?mutant-im-buendel";
const SCHALTER = `(globalThis.__stryker__ ??= {}).activeMutant = ${JSON.stringify(env.__STRYKER_ACTIVE_MUTANT__)};\n`;

export function mitSchalter(optionen) {
  if (optionen.absWorkingDir !== REPO) return optionen;
  return { ...optionen, banner: { ...optionen.banner, js: `${SCHALTER}${optionen.banner?.js ?? ""}` } };
}

function ersatzModul(echt) {
  return `
import { buildSync as echtesBuildSync } from ${JSON.stringify(echt)};
import { mitSchalter } from ${JSON.stringify(import.meta.url)};
export * from ${JSON.stringify(echt)};
export { default } from ${JSON.stringify(echt)};
export const buildSync = (optionen) => echtesBuildSync(mitSchalter(optionen));
`;
}

registerHooks({
  resolve(name, kontext, weiter) {
    const ziel = weiter(name, kontext);
    if (name !== "esbuild" || !kontext.conditions.includes("import")) return ziel;
    return { url: `${ziel.url}${ERSATZ}`, format: "module", shortCircuit: true };
  },
  load(url, kontext, weiter) {
    if (!url.endsWith(ERSATZ)) return weiter(url, kontext);
    return { format: "module", source: ersatzModul(url.slice(0, -ERSATZ.length)), shortCircuit: true };
  },
});
