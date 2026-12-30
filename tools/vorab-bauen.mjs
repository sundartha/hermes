import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { env } from "node:process";

import { VORAB_ORDNER, vorabDatei } from "./vorab-laden.mjs";

const TYPEN = join(VORAB_ORDNER, "typen");

rmSync(VORAB_ORDNER, { recursive: true, force: true });
mkdirSync(TYPEN, { recursive: true });
mkdirSync(env.VORAB_WIDGETS, { recursive: true });
const dateien = globSync("{src,test,scripts,tools}/**/*.ts", { exclude: (pfad) => pfad === "node_modules" }).filter((pfad) => !pfad.endsWith(".d.ts"));
for (const datei of dateien) {
  const quelltext = readFileSync(datei, "utf8");
  writeFileSync(vorabDatei(quelltext), stripTypeScriptTypes(quelltext));
}
env.VORAB_WIDGETS_SCHREIBEN = "ja";
await import("../src/ui/widget-catalog.ts");
console.log(`${dateien.length} TypeScript-Dateien umgewandelt, ${globSync("*", { cwd: env.VORAB_WIDGETS }).length} Widget-Skripte gebaut.`);
