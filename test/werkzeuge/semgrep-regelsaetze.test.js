import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const QUELLDATEI = "verpasst.js";
const NODE_PASSWORD = {
  path: QUELLDATEI,
  check_id: "ajinabraham.njsscan.generic.hardcoded_secrets.node_password",
  start: { line: 1 },
  extra: { message: "Treffer", lines: "requires login" },
};

function semgrepSchritt(scanBefehle) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\n${scanBefehle}\n`);
  chmodSync(programm, 0o755);
  writeFileSync(join(ordner, QUELLDATEI), 'const verpasst = "x";\n');
  const lauf = spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
  return { ordner, status: lauf.status, ausgabe: lauf.stdout };
}

const antwort = (ergebnisse) => `printf '%s' '${JSON.stringify({ results: ergebnisse, errors: [] })}'`;

test("Der Schritt semgrep prueft genau mit den Regelsaetzen p/javascript und p/expressjs", () => {
  const { ordner } = semgrepSchritt(`printf '%s\\n' "$@" > argumente.txt\n${antwort([])}`);
  const argumente = readFileSync(join(ordner, "argumente.txt"), "utf8").trimEnd().split("\n");
  const regelsaetze = argumente.filter((_, stelle) => argumente[stelle - 1] === "--config");
  assert.equal(argumente[0], "scan");
  assert.deepEqual(regelsaetze.toSorted(), ["p/expressjs", "p/javascript"], "semgrep scan bekommt genau die Regelsaetze p/javascript und p/expressjs");
});

test("const verpasst = \"x\" haelt den Schritt semgrep nicht auf, weil der Regelsatz nodejsscan nicht laeuft", () => {
  const lauf = semgrepSchritt(`case " $* " in *" p/nodejsscan "*) ${antwort([NODE_PASSWORD])}; exit 1;; esac\n${antwort([])}`);
  assert.equal(lauf.status, 0, `der Fehlalarm node_password darf den Schritt nicht rot machen: ${lauf.ausgabe}`);
});
