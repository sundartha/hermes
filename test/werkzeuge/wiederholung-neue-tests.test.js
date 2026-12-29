import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import { wiederholungsTests } from "../../tools/pruefen.mjs";
import { EREIGNISSE, bashSchritt, runnerUmgebung, umgebungVon } from "../helpers/workflow-ausdruck.js";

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
const ERSTER_WEBLAUF = 1;
const ZEHN_RUNDEN = /\b\d+\/10\b|10 mal/;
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

function npmErsetzen(ordner, attrappe) {
  const bin = join(ordner, "bin");
  schreibe(ordner, "bin/npm", attrappe);
  chmodSync(join(bin, "npm"), 0o755);
  return `${bin}${delimiter}${process.env.PATH}`;
}

function repoMitPr(ordner, geaenderte) {
  const repo = join(ordner, "repo");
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
  return { repo, basis };
}

function wiederholungMit(geaenderte, { roterWeblauf = 0 } = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-"));
  try {
    const protokoll = join(ordner, "npm.log");
    const pfadMitAttrappe = npmErsetzen(ordner, NPM_ATTRAPPE);
    writeFileSync(protokoll, "");
    const { repo, basis } = repoMitPr(ordner, geaenderte);
    const umgebung = { ...process.env, PATH: pfadMitAttrappe, NPM_PROTOKOLL: protokoll, ROTER_WEBLAUF: String(roterWeblauf) };
    delete umgebung.PUBLIC_GATEWAY_URL;
    const { status, stdout } = spawnSync(process.execPath, [PRUEFEN, "wiederholung", "--basis", basis], { cwd: repo, env: umgebung, encoding: "utf8" });
    return { status, stdout, aufrufe: readFileSync(protokoll, "utf8").split("\n").filter(Boolean) };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Neue und geänderte Web-Tests laufen einmal mit eigener Gateway-Adresse, zusätzlich zu den Tests unter test/ ohne sie", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js", "apps/web/test/alt.test.js", "apps/web/test/lang-helper.js", "test/b/a.test.js"]);
  assert.equal(status, 0, stdout);
  const web = `${WEB_ADRESSE}|test -- apps/web/test/alt.test.js apps/web/test/neu.test.js -- --test-concurrency=4`;
  const ohne = `${OHNE_ADRESSE}|test -- test/b/a.test.js -- --test-concurrency=4`;
  assert.deepEqual(aufrufe.toSorted(), [web, ohne].toSorted(), "Ein Durchgang führt jede Testdatei genau einmal aus, die zehn Durchgänge laufen als eigene Jobs");
  assert.doesNotMatch(stdout, ZEHN_RUNDEN, "Die Ausgabe nennt keine Runde von zehn");
});

test("Ändert ein PR nur Web-Tests, gibt es keinen Aufruf ohne Testdatei", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js"]);
  assert.equal(status, 0, stdout);
  assert.deepEqual(aufrufe, [`${WEB_ADRESSE}|test -- apps/web/test/neu.test.js -- --test-concurrency=4`], "Die Web-Tests laufen genau einmal");
});

test("Ändert ein PR nur Tests unter test/, gibt es keinen Web-Aufruf", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["test/b/a.test.js"]);
  assert.equal(status, 0, stdout);
  assert.deepEqual(aufrufe, [`${OHNE_ADRESSE}|test -- test/b/a.test.js -- --test-concurrency=4`], "Die Tests unter test/ laufen genau einmal");
});

test("Ändert ein PR keine Testdatei, endet die Wiederholung grün ohne Testlauf", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["src/a.js", "apps/web/test/lang-helper.js"]);
  assert.equal(status, 0, stdout);
  assert.deepEqual(aufrufe, []);
  assert.match(stdout, /Wiederholung: keine neue oder geänderte Testdatei\./);
});

test("Ein roter Web-Lauf beendet die Wiederholung mit Exit 1, ohne ihn neu zu starten", () => {
  const { status, stdout, aufrufe } = wiederholungMit(["apps/web/test/neu.test.js", "test/b/a.test.js"], { roterWeblauf: ERSTER_WEBLAUF });
  assert.equal(status, 1, stdout);
  const web = `${WEB_ADRESSE}|test -- apps/web/test/neu.test.js -- --test-concurrency=4`;
  assert.equal(aufrufe.filter((zeile) => zeile === web).length, ERSTER_WEBLAUF, "Ein roter Lauf wird nicht still wiederholt");
  assert.doesNotMatch(stdout, ZEHN_RUNDEN, "Die Ausgabe nennt keine Runde von zehn");
});

const CI = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
const HERMES_EINGABEN = {};
const WIEDERHOLUNG_JOB = "wiederholung";
const ZAHL_DER_WIEDERHOLUNGEN = 10;

function wiederholungsJob() {
  const job = CI.jobs[WIEDERHOLUNG_JOB];
  assert.ok(job, "ci.yml hat einen Job wiederholung");
  return job;
}

test("Die CI hat keinen Job rotprobe mehr, sondern zehn gleichzeitige Jobs Wiederholung n/10", () => {
  assert.equal(Object.hasOwn(CI.jobs, "rotprobe"), false, "Der Job rotprobe entfällt");
  const job = wiederholungsJob();
  assert.equal(job.strategy?.["fail-fast"], false, "Ein roter Durchgang bricht die anderen nicht ab");
  assert.equal(job.needs, "widget-auswahl", "Die Wiederholung wartet nur auf die Widget-Auswahl, die ihr sagt, ob sie Chromium braucht");
  const schluessel = Object.keys(job.strategy?.matrix ?? {});
  assert.equal(schluessel.length, 1, "Die Matrix hat genau eine Achse");
  const werte = job.strategy.matrix[schluessel[0]];
  assert.deepEqual(werte, Array.from({ length: ZAHL_DER_WIEDERHOLUNGEN }, (_, index) => index + 1), "Die Matrix hat genau zehn Einträge 1 bis 10");
  assert.match(job.name, new RegExp(`^Wiederholung \\$\\{\\{\\s*matrix\\.${schluessel[0]}\\s*\\}\\}/\\$\\{\\{\\s*strategy\\.job-total\\s*\\}\\}$`), "Name je Eintrag: Wiederholung <Nummer>/10");
});

test("Der Job wiederholung installiert die Pakete unter apps/web und startet Postgres, bevor er die Tests wiederholt", () => {
  const lies = (pfad) => parse(readFileSync(new URL(`../../${pfad}`, import.meta.url), "utf8"));
  const schritte = wiederholungsJob().steps;
  const installation = schritte.findIndex((schritt) => schritt.uses === "./.github/actions/node-npm-ci");
  const postgres = schritte.findIndex((schritt) => schritt.uses === "./.github/actions/postgres");
  const wiederholung = schritte.findIndex((schritt) => String(schritt.run).includes("pruefen.mjs wiederholung --basis"));
  const vorgabe = lies(".github/actions/node-npm-ci/action.yml").inputs.web.default;
  assert.equal(String(schritte[installation]?.with?.web ?? vorgabe), "true");
  assert.ok(postgres >= 0 && wiederholung > postgres, `Postgres bei ${postgres}, Wiederholung bei ${wiederholung}`);
  assert.ok(wiederholung > installation, `Installation bei ${installation}, Wiederholung bei ${wiederholung}`);
});

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const AUSDRUCK_FUNKTIONEN = { always: () => true, success: () => true, failure: () => false, cancelled: () => false, fromJSON: (text) => JSON.parse(text), contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };

function auswerten(ausdruck, steps) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  const javaScript = ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
  const github = { event_name: "pull_request", event: { action: "synchronize" } };
  return Boolean(new Function("github", "steps", "inputs", ...Object.keys(AUSDRUCK_FUNKTIONEN), `return ${javaScript};`)(github, steps, HERMES_EINGABEN, ...Object.values(AUSDRUCK_FUNKTIONEN)));
}

function torSchritt(schritt) {
  const verweis = /steps\.([A-Za-z0-9_-]+)\.outputs\./.exec(String(schritt?.if ?? ""))?.[1];
  assert.ok(verweis, `Schritt „${schritt?.name}“ hängt an der Ausgabe eines früheren Schritts, ob eine Testdatei geändert ist`);
  const tor = wiederholungsJob().steps.find((kandidat) => kandidat.id === verweis);
  assert.ok(tor?.run, `Schritt mit id ${verweis} fehlt oder führt nichts aus`);
  return tor;
}

function mitEchtenWerkzeugen(skript) {
  return skript.replaceAll("node tools/", `node ${join(WURZEL, "tools")}/`);
}

function ausgabenDesTors(tor, geaenderte) {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-tor-"));
  try {
    const { repo, basis } = repoMitPr(ordner, geaenderte);
    const ausgabe = join(ordner, "ausgabe");
    writeFileSync(ausgabe, "");
    const { status, stderr } = spawnSync("bash", ["-c", mitEchtenWerkzeugen(tor.run)], { cwd: repo, env: { ...process.env, BASIS: basis, GITHUB_OUTPUT: ausgabe }, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return Object.fromEntries(readFileSync(ausgabe, "utf8").split("\n").filter((zeile) => zeile.includes("=")).map((zeile) => [zeile.slice(0, zeile.indexOf("=")), zeile.slice(zeile.indexOf("=") + 1)]));
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Ändert ein PR keine Testdatei, startet der Job wiederholung weder Postgres noch npm ci, sonst beide", () => {
  const schritte = wiederholungsJob().steps;
  const teure = [schritte.find((schritt) => schritt.uses === "./.github/actions/postgres"), schritte.find((schritt) => schritt.uses === "./.github/actions/node-npm-ci")];
  for (const schritt of teure) {
    const tor = torSchritt(schritt);
    assert.ok(schritte.indexOf(tor) < schritte.indexOf(schritt), `Schritt „${tor.name}“ läuft vor „${schritt.name}“`);
    const ohneTest = { [tor.id]: { outputs: ausgabenDesTors(tor, ["src/a.js", "test/b/hilfe.js"]) } };
    assert.equal(auswerten(schritt.if, ohneTest), false, `„${schritt.name}“ läuft nicht, wenn der PR keine Testdatei ändert`);
    for (const testdatei of ["test/b/a.test.js", "apps/web/test/neu.test.js"]) {
      const mitTest = { [tor.id]: { outputs: ausgabenDesTors(tor, ["src/a.js", testdatei]) } };
      assert.equal(auswerten(schritt.if, mitTest), true, `„${schritt.name}“ läuft, wenn der PR ${testdatei} ändert`);
    }
  }
});

const NPM_MIT_DATENBANK_ATTRAPPE = `#!/bin/sh
printf 'HERMES_TESTDATENBANK=%s HERMES_TEST_POSTGRES_URL=%s npm %s\\n' "$HERMES_TESTDATENBANK" "$HERMES_TEST_POSTGRES_URL" "$*" >> "$NPM_PROTOKOLL"
exit "$NPM_EXIT"
`;

async function wiederholungsSchrittDerCi(geaenderte, { npmExit }) {
  const ordner = mkdtempSync(join(tmpdir(), "wiederholung-ci-"));
  try {
    const protokoll = join(ordner, "npm.log");
    writeFileSync(protokoll, "");
    const pfadMitAttrappe = npmErsetzen(ordner, NPM_MIT_DATENBANK_ATTRAPPE);
    const { repo, basis } = repoMitPr(ordner, geaenderte);
    const job = wiederholungsJob();
    const schritt = job.steps.find((kandidat) => kandidat.name === "Neue und geänderte Tests wiederholen");
    assert.ok(schritt, "Der Job wiederholung hat den Schritt „Neue und geänderte Tests wiederholen“");
    const kontext = { github: EREIGNISSE.pull_request };
    const ausWorkflow = Object.assign({}, ...[CI, job, schritt].map((ebene) => umgebungVon(ebene, kontext)));
    const umgebung = runnerUmgebung({ ...ausWorkflow, BASIS: basis, PATH: pfadMitAttrappe, NPM_PROTOKOLL: protokoll, NPM_EXIT: String(npmExit) });
    const { status, ausgabe } = await bashSchritt({ ...schritt, run: mitEchtenWerkzeugen(schritt.run) }, { cwd: repo, umgebung });
    return { status, ausgabe, aufrufe: readFileSync(protokoll, "utf8").split("\n").filter(Boolean) };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Die CI wiederholt eine neue oder geänderte Testdatei auf dem echten Postgres des Jobs", async () => {
  const { status, ausgabe, aufrufe } = await wiederholungsSchrittDerCi(["test/b/a.test.js"], { npmExit: 0 });
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(aufrufe, ["HERMES_TESTDATENBANK=postgres HERMES_TEST_POSTGRES_URL=postgres://postgres@localhost:5432/postgres npm test -- test/b/a.test.js -- --test-concurrency=4"]);
});

test("Ist eine geänderte Testdatei in der Wiederholung rot, wird der CI-Schritt rot und sagt, wie man sie lokal auf Postgres nachstellt", async () => {
  const { status, ausgabe } = await wiederholungsSchrittDerCi(["test/b/a.test.js"], { npmExit: 1 });
  assert.equal(status, 1, ausgabe);
  assert.match(ausgabe, /HERMES_TESTDATENBANK=postgres/);
});
