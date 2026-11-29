import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import { wiederholungsTests } from "../../tools/pruefen.mjs";

test("nur Testdateien werden wiederholt, sortiert", () => {
  const dateien = ["src/a.js", "test/b/z.test.js", "test/b/a.test.ts", "test/b/hilfe.js", "tools/pruefen.mjs"];
  assert.deepEqual(wiederholungsTests(dateien), ["test/b/a.test.ts", "test/b/z.test.js"]);
});

test("Web-Testdateien unter apps/web/test werden wiederholt, Web-Hilfsdateien und apps/web/src nicht", () => {
  const dateien = ["test/b/a.test.js", "apps/web/test/unter/z.test.js", "apps/web/test/api.test.js", "apps/web/test/lang-helper.js", "apps/web/src/lib/api.test.js", "apps/web/src/lib/api.js", "apps/web/test/api.test.js.snap", "x/apps/web/test/fremd.test.js"];
  assert.deepEqual(wiederholungsTests(dateien), ["apps/web/test/api.test.js", "apps/web/test/unter/z.test.js", "test/b/a.test.js"]);
});

const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));
const OHNE_ADRESSE = "ohne";
const WEB_ADRESSE = "https://gateway.example";
const LAEUFE = 10;
const ROTER_LAUF = 3;
const NPM_ATTRAPPE = `#!/bin/sh
printf '%s|%s\\n' "\${PUBLIC_GATEWAY_URL-${OHNE_ADRESSE}}" "$*" >> "$NPM_PROTOKOLL"
if [ -n "\${PUBLIC_GATEWAY_URL-}" ] && [ "$(grep -c '^https' "$NPM_PROTOKOLL")" = "$ROTER_WEBLAUF" ]; then exit 1; fi
`;

function git(ordner, ...args) {
  return execFileSync("git", args, { cwd: ordner, encoding: "utf8" }).trim();
}

function schreibe(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function wiederholungMit(geaenderte, { roterWeblauf = 0 } = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-"));
  try {
    const repo = join(ordner, "repo");
    const protokoll = join(ordner, "npm.log");
    schreibe(ordner, "bin/npm", NPM_ATTRAPPE);
    chmodSync(join(ordner, "bin/npm"), 0o755);
    writeFileSync(protokoll, "");
    schreibe(repo, "apps/web/test/alt.test.js", "alt\n");
    git(repo, "init", "-q", "-b", "master");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "basis");
    const basis = git(repo, "rev-parse", "HEAD");
    for (const pfad of geaenderte) schreibe(repo, pfad, "neu\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "pr");
    const umgebung = { ...process.env, PATH: `${join(ordner, "bin")}${delimiter}${process.env.PATH}`, NPM_PROTOKOLL: protokoll, ROTER_WEBLAUF: String(roterWeblauf) };
    delete umgebung.PUBLIC_GATEWAY_URL;
    const { status, stdout } = spawnSync(process.execPath, [PRUEFEN, "wiederholung", "--basis", basis], { cwd: repo, env: umgebung, encoding: "utf8" });
    return { status, stdout, aufrufe: readFileSync(protokoll, "utf8").split("\n").filter(Boolean) };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const zehnmal = (aufruf) => Array.from({ length: LAEUFE }, () => aufruf);

test("Neue und geänderte Web-Tests laufen 10 mal mit eigener Gateway-Adresse, zusätzlich zu den Tests unter test/ ohne sie", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js", "apps/web/test/alt.test.js", "apps/web/test/lang-helper.js", "test/b/a.test.js"]);
  assert.equal(status, 0, stdout);
  const web = `${WEB_ADRESSE}|test -- apps/web/test/alt.test.js apps/web/test/neu.test.js -- --test-concurrency=4`;
  const ohne = `${OHNE_ADRESSE}|test -- test/b/a.test.js -- --test-concurrency=4`;
  assert.deepEqual(aufrufe.toSorted(), [...zehnmal(web), ...zehnmal(ohne)].toSorted());
  assert.match(stdout, /Wiederholung: 3 Testdateien 10 mal hintereinander grün\./);
});

test("Ändert ein PR nur Web-Tests, gibt es keinen Aufruf ohne Testdatei", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js"]);
  assert.equal(status, 0, stdout);
  assert.deepEqual(aufrufe, zehnmal(`${WEB_ADRESSE}|test -- apps/web/test/neu.test.js -- --test-concurrency=4`));
});

test("Ändert ein PR nur Tests unter test/, gibt es keinen Web-Aufruf", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["test/b/a.test.js"]);
  assert.equal(status, 0, stdout);
  assert.deepEqual(aufrufe, zehnmal(`${OHNE_ADRESSE}|test -- test/b/a.test.js -- --test-concurrency=4`));
});

test("Ein roter Web-Lauf beendet die Wiederholung rot und nennt die Nummer", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js", "test/b/a.test.js"], { roterWeblauf: ROTER_LAUF });
  assert.notEqual(status, 0, stdout);
  assert.match(stdout, /Wiederholung 3\/10 rot/);
  assert.doesNotMatch(stdout, /Wiederholung 4\/10/);
  const web = `${WEB_ADRESSE}|test -- apps/web/test/neu.test.js -- --test-concurrency=4`;
  assert.equal(aufrufe.filter((zeile) => zeile === web).length, ROTER_LAUF);
});

test("Der Job Rotprobe installiert die Pakete unter apps/web, bevor er die Tests wiederholt", () => {
  const lies = (pfad) => parse(readFileSync(new URL(`../../${pfad}`, import.meta.url), "utf8"));
  const schritte = lies(".github/workflows/ci.yml").jobs.rotprobe.steps;
  const installation = schritte.findIndex((schritt) => schritt.uses === "./.github/actions/node-npm-ci");
  const wiederholung = schritte.findIndex((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung"));
  const vorgabe = lies(".github/actions/node-npm-ci/action.yml").inputs.web.default;
  assert.equal(String(schritte[installation]?.with?.web ?? vorgabe), "true");
  assert.ok(wiederholung > installation, `Installation bei ${installation}, Wiederholung bei ${wiederholung}`);
});
