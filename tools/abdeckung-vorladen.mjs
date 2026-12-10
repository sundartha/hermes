import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process, { env } from "node:process";

import { ARBEITSORDNER_VARIABLE, prozessordner, testordner } from "./abdeckung-zuordnung.mjs";

const arbeit = env[ARBEITSORDNER_VARIABLE];
const skript = process.argv[1] ?? "";

if (arbeit && /\.test\.[cm]?[jt]s$/.test(skript)) {
  const datei = relative(process.cwd(), skript);
  mkdirSync(prozessordner(arbeit), { recursive: true });
  writeFileSync(join(prozessordner(arbeit), String(process.pid)), datei);
  env.NODE_V8_COVERAGE = testordner(arbeit, datei);
  delete env[ARBEITSORDNER_VARIABLE];
  env.NODE_OPTIONS = (env.NODE_OPTIONS ?? "").replace(`--import=${import.meta.url}`, "").trim();
}
