import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { enableCompileCache, registerHooks } from "node:module";
import { join } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

export const VORAB_ORDNER = fileURLToPath(new URL("../.vorab", import.meta.url));

export const vorabDatei = (quelltext) => join(VORAB_ORDNER, "typen", `${createHash("sha1").update(quelltext).digest("hex")}.js`);

function umgewandelt(url) {
  try {
    return readFileSync(vorabDatei(readFileSync(fileURLToPath(url))));
  } catch {
    return undefined;
  }
}

env.VORAB_WIDGETS = join(VORAB_ORDNER, "widgets");
if (env.NODE_V8_COVERAGE === undefined) enableCompileCache(join(VORAB_ORDNER, "kompiliert"));

registerHooks({
  load(url, kontext, weiter) {
    const source = kontext.format === "module-typescript" ? umgewandelt(url) : undefined;
    return source === undefined ? weiter(url, kontext) : { format: "module", source, shortCircuit: true };
  },
});
