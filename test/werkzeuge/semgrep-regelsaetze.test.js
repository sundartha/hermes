import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const SEMGREP_OHNE_TREFFER = `#!/bin/sh
if [ "$1" = "--version" ]; then echo 1; exit 0; fi
printf '%s\\n' "$@" > argumente.txt
printf '%s' '${JSON.stringify({ results: [], errors: [] })}'
`;

test("Der Schritt semgrep prueft genau mit den Regelsaetzen p/javascript und p/expressjs", () => {
  const ordner = neuerTempOrdner("semgrep-attrappe-");
  writeFileSync(join(ordner, "semgrep"), SEMGREP_OHNE_TREFFER);
  chmodSync(join(ordner, "semgrep"), 0o755);
  spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
  const argumente = readFileSync(join(ordner, "argumente.txt"), "utf8").trimEnd().split("\n");
  const regelsaetze = argumente.filter((_, stelle) => argumente[stelle - 1] === "--config");
  assert.equal(argumente[0], "scan");
  assert.deepEqual(regelsaetze.toSorted(), ["p/expressjs", "p/javascript"]);
});
