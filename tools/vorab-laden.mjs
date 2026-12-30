import { readFileSync } from "node:fs";
import { enableCompileCache, registerHooks } from "node:module";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { KOMPILIERT, umgewandelteDatei } from "./vorab-ablage.mjs";

function umgewandelt(pfad) {
  try {
    return readFileSync(umgewandelteDatei(readFileSync(pfad)), "utf8");
  } catch (fehler) {
    if (fehler.code === "ENOENT") return undefined;
    throw fehler;
  }
}

function ortWieBeiNode({ url, pfad, conditions }) {
  return conditions.includes("require") ? pfad : url;
}

registerHooks({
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
