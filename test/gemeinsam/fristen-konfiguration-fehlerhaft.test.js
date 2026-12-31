import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { BASE_ENV, ROOT } from "../helpers.js";

const SKRIPT = [
  'import("./src/config.ts").then(({ configFatalErrors }) =>',
  "  process.stdout.write(JSON.stringify(configFatalErrors())));",
].join("\n");

function befunde(env) {
  const ausgabe = execFileSync(process.execPath, ["--input-type=module", "-e", SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, NODE_ENV: "test", ...env }),
    encoding: "utf8",
  });
  return JSON.parse(ausgabe);
}

const UNGUELTIG = /^(\w+)="abc" ist keine gueltige Zahl/;

test("Fristen-Einstellungen: Hermes nennt beim Start jede ungültige Zahl beim Namen", () => {
  const liste = befunde({ FRISTEN_TAKT_MS: "abc", FRISTEN_LIMIT_JE_MANDANT: "abc", ERGEBNIS_WARTEZEIT_MS: "abc" });
  const genannt = liste.flatMap((befund) => befund.match(UNGUELTIG)?.[1] ?? []);
  assert.deepEqual(genannt.sort(), ["ERGEBNIS_WARTEZEIT_MS", "FRISTEN_LIMIT_JE_MANDANT", "FRISTEN_TAKT_MS"]);
});
