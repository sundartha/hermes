import { enableCompileCache, registerHooks } from "node:module";
import { join } from "node:path";
import { env } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { KOMPILIERT, liesWennDa, umgewandelteDatei, WURZEL } from "./vorab-ablage.mjs";

const WIDGET_BAU = pathToFileURL(join(WURZEL, "src/ui/widget-bauen.ts")).href;
const VORAB_ESBUILD = import.meta.resolve("./vorab-esbuild.mjs");

function umgewandelt(pfad) {
  const quelle = liesWennDa(pfad);
  return quelle && liesWennDa(umgewandelteDatei(quelle))?.toString("utf8");
}

function ortWieBeiNode({ url, pfad, conditions }) {
  return conditions.includes("require") ? pfad : url;
}

registerHooks({
  resolve(ziel, kontext, weiter) {
    const bautWidgets = ziel === "esbuild" && kontext.parentURL === WIDGET_BAU;
    return bautWidgets ? { url: VORAB_ESBUILD, format: "module", shortCircuit: true } : weiter(ziel, kontext);
  },
  load(url, kontext, weiter) {
    if (kontext.format !== "module-typescript" || !url.startsWith("file:")) return weiter(url, kontext);
    const pfad = fileURLToPath(url);
    const text = umgewandelt(pfad);
    if (text === undefined) return weiter(url, kontext);
    const ort = ortWieBeiNode({ url, pfad, conditions: kontext.conditions });
    return { format: "module", shortCircuit: true, source: `${text}\n\n//# sourceURL=${ort}` };
  },
});

const zwischenspeicherVerfaelschtMessung = Boolean(env.NODE_V8_COVERAGE);
if (!zwischenspeicherVerfaelschtMessung) enableCompileCache(KOMPILIERT);
