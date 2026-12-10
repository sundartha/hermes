import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process, { env } from "node:process";

import { ARBEITSORDNER_VARIABLE, prozessordner, TESTDATEI_MERKER, testordner } from "./abdeckung-zuordnung.mjs";

const arbeit = env[ARBEITSORDNER_VARIABLE];
const skript = process.argv[1] ?? "";

if (arbeit && !env[TESTDATEI_MERKER] && /\.test\.[cm]?[jt]s$/.test(skript)) {
  const datei = relative(process.cwd(), skript);
  env[TESTDATEI_MERKER] = datei;
  mkdirSync(prozessordner(arbeit), { recursive: true });
  writeFileSync(join(prozessordner(arbeit), String(process.pid)), datei);
  env.NODE_V8_COVERAGE = testordner(arbeit, datei);
}
