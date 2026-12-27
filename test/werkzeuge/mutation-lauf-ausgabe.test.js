import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";

const ciIssues = await ladeCiIssues();
const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;
const VERWEIS = 'export const ziel = new URL("./ziel.js", import.meta.url);\n';
const BERICHT_SCHREIBER = [
  'import { readFileSync, writeFileSync } from "node:fs";',
  "const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "const mutant = { id: '4', mutatorName: 'BooleanLiteral', replacement: 'false', location: { start: { line: 1, column: 24 }, end: { line: 1, column: 25 } } };",
  "writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files: { 'src/ui/ziel.js': { source: readFileSync('src/ui/ziel.js', 'utf8'), mutants: [mutant] } } }));",
  "",
].join("\n");

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && name !== "TEIL" && name !== "TEILE");
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function imRepo(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function programm(pfad, zeilen) {
  writeFileSync(pfad, ["#!/bin/sh", ...zeilen, ""].join("\n"));
  chmodSync(pfad, AUSFUEHRBAR);
}

function baueProbe(arbeit) {
  const ordner = join(arbeit, "repo");
  const attrappen = join(arbeit, "bin");
  mkdirSync(ordner);
  mkdirSync(attrappen);
  imRepo(ordner, "init", "-q");
  legeAn(ordner, "src/ui/verweis.js", VERWEIS);
  legeAn(ordner, "src/ui/ziel.js", "globalThis.a = 1;\n");
  legeAn(ordner, "test/verweis.test.js", 'import "./helfer.js";\n');
  imRepo(ordner, "add", "--", ".");
  imRepo(ordner, "commit", "-q", "-m", "basis");
  writeFileSync(join(arbeit, "bericht.mjs"), BERICHT_SCHREIBER);
  programm(join(attrappen, "npx"), [`node "${join(arbeit, "bericht.mjs")}" "$@"`]);
  return { ordner, basis: imRepo(ordner, "rev-parse", "HEAD"), attrappen };
}

function mutationsLauf({ ordner, basis, attrappen }, zusatz = {}) {
  const ergebnis = spawnSync("node", [PRUEFEN, "mutation", "--basis", basis], {
    cwd: ordner,
    env: umgebungOhneGit({ PATH: `${attrappen}:${process.env.PATH}`, ...zusatz }),
    encoding: "utf8",
  });
  return { gruen: ergebnis.status === 0, text: ergebnis.stdout + ergebnis.stderr };
}

function mitProbe(ablauf) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutation-lauf-"));
  try {
    return ablauf(baueProbe(arbeit));
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

function aendere(probe, pfad) {
  writeFileSync(join(probe.ordner, pfad), "globalThis.geaendert = 2;\n");
}

function legeTestAn(probe, pfad, inhalt) {
  legeAn(probe.ordner, pfad, inhalt);
  imRepo(probe.ordner, "add", "--", pfad);
}

test("Ohne Teilangabe zählt der Lauf jeden Mutanten als ein einziger Teil", () => {
  mitProbe((probe) => {
    aendere(probe, "src/ui/ziel.js");
    const { text, gruen } = mutationsLauf(probe);
    assert.match(text, /### Mutation 1\/1 auf den geänderten Zeilen/);
    assert.match(text, /0 von 1 Mutanten getötet, 1 nicht getötet\b/, "Die Zählzeile nennt getötete und nicht getötete Mutanten, keine Begründung");
    assert.doesNotMatch(text, /NaN/);
    assert.equal(gruen, false);
  });
});

test("Ein Lauf ohne geänderte Zeilen meldet sich als leer und nennt keine Zählung", () => {
  mitProbe((probe) => {
    const { text, gruen } = mutationsLauf(probe);
    assert.match(text, /Leerer Lauf: keine Mutanten auf geänderten Zeilen unter src\/, nichts geprüft\./);
    assert.doesNotMatch(text, /0 von 0|NaN/);
    assert.equal(gruen, true);
  });
});

test("Ein leerer Teil nennt seine Nummer aus der CI-Angabe", () => {
  mitProbe((probe) => {
    const { text } = mutationsLauf(probe, { TEIL: "1", TEILE: "2" });
    assert.match(text, /### Mutation 2\/2 auf den geänderten Zeilen/);
  });
});

test("Eine im PR geänderte Testdatei steht in der Planzeile vor allen, die unverändert sind", () => {
  mitProbe((probe) => {
    for (const pfad of ["test/a-alt.test.js", "test/z-neu.test.js"]) legeTestAn(probe, pfad, "");
    imRepo(probe.ordner, "commit", "-q", "-m", "tests");
    const basis = imRepo(probe.ordner, "rev-parse", "HEAD");
    legeTestAn(probe, "test/z-neu.test.js", "// geändert\n");
    aendere(probe, "src/ui/ziel.js");
    const { text } = mutationsLauf({ ...probe, basis });
    assert.match(text, /src\/ui\/ziel\.js:1-1: 0 von 3 Testdateien mit Abdeckung, zuerst die im PR geänderten: test\/z-neu\.test\.js\n/);
  });
});

const PROTOKOLL_SCHREIBER = [
  'import { appendFileSync, readFileSync } from "node:fs";',
  "const plan = JSON.parse(readFileSync(process.env.MUTATION_PLAN, 'utf8'));",
  "appendFileSync(plan.protokoll, JSON.stringify({ id: '4', ergebnis: 'überlebt', ausgeschlossen: ['test/verweis.test.js'], dauer: 12, laeufe: 3 }) + '\\n');",
  "",
].join("\n");

test("Ein Mutant, bei dem eine Testdatei als Basis rot ausgeschlossen wurde, bekommt in der Ausgabe eine Zeile „Basis rot …“", () => {
  mitProbe((probe) => {
    writeFileSync(join(probe.attrappen, "protokoll.mjs"), PROTOKOLL_SCHREIBER);
    programm(join(probe.attrappen, "npx"), [`node "${join(probe.attrappen, "..", "bericht.mjs")}" "$@"`, `node "${join(probe.attrappen, "protokoll.mjs")}"`]);
    aendere(probe, "src/ui/ziel.js");
    const zeilen = mutationsLauf(probe).text.split("\n");
    const eigene = zeilen.findIndex((zeile) => zeile.startsWith("src/ui/ziel.js:1/4 "));
    assert.match(zeilen[eigene], / → überlebt {2}\(12 s, 3 Läufe\)$/);
    assert.equal(zeilen[eigene + 1], "Basis rot: test/verweis.test.js war bei src/ui/ziel.js:1/4 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen");
  });
});

const QUELLE_MIT_SONDERZEICHEN = ["export const oder = (a, b) => a || b;", "export const text = (x) => `t${x}`;", "export function eins() {", "  return 1;", "}", ""].join("\n");
const DREI_UNBEMERKTE_FEHLER = [
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  "const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "const plan = JSON.parse(readFileSync(process.env.MUTATION_PLAN, 'utf8'));",
  "const source = readFileSync('src/ui/ziel.js', 'utf8');",
  "const stelle = (offset) => ({ line: source.slice(0, offset).split('\\n').length, column: offset - source.lastIndexOf('\\n', offset - 1) });",
  "const fehler = [['LogicalOperator', 'a || b', 'a && b'], ['StringLiteral', '`t${x}`', '``'], ['BlockStatement', '{\\n  return 1;\\n}', '{}']];",
  "const mutants = fehler.map(([mutatorName, original, replacement], id) => ({ id: String(id), mutatorName, replacement, location: { start: stelle(source.indexOf(original)), end: stelle(source.indexOf(original) + original.length) } }));",
  "writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files: { 'src/ui/ziel.js': { source, mutants } } }));",
  "for (const { id } of mutants) appendFileSync(plan.protokoll, JSON.stringify({ id, ergebnis: 'überlebt', unbemerkt: true, dauer: 1, laeufe: 1 }) + '\\n');",
  "",
].join("\n");

async function issueNachMerge(log) {
  const angelegt = [];
  const antworten = {
    "/pulls/101": { number: 101, merged_at: "2026-12-10T12:00:00Z", base: { ref: "master" }, head: { sha: "a1" }, html_url: "https://github.com/sundartha/hermes/pull/101" },
    "/actions/workflows/ci.yml/runs": { workflow_runs: [{ id: 201, created_at: "2026-12-10T10:00:00Z", html_url: "https://github.com/sundartha/hermes/actions/runs/201" }] },
    "/actions/runs/201/jobs": { jobs: [{ id: 1, name: "Mutation 1/1", status: "completed", conclusion: "failure" }] },
  };
  const github = {
    lesen: async (pfad) => antworten[pfad.split("?")[0]],
    alleSeiten: async () => [],
    log: async () => log,
    senden: async (pfad, methode, koerper) => {
      angelegt.push(koerper);
      return { number: 901 };
    },
  };
  await ciIssues.mutationNachMerge(github, { GITHUB_EVENT_NAME: "pull_request", PR_NUMMER: "101", GITHUB_RUN_ID: "201", GITHUB_REPOSITORY: "sundartha/hermes" });
  assert.equal(angelegt.length, 1, "Drei unbemerkte Fehler ergeben genau ein Issue");
  return angelegt[0].body;
}

test("Das Issue zeigt zu jedem Fehler den ursprünglichen und den geänderten Code, auch mit senkrechten Strichen, Backticks und Umbrüchen", async () => {
  const log = mitProbe((probe) => {
    writeFileSync(join(probe.attrappen, "..", "bericht.mjs"), DREI_UNBEMERKTE_FEHLER);
    legeAn(probe.ordner, "src/ui/ziel.js", QUELLE_MIT_SONDERZEICHEN);
    return mutationsLauf(probe).text;
  });
  const zeilen = (await issueNachMerge(log)).split("\n").filter((zeile) => zeile.includes("src/ui/ziel.js"));
  assert.deepEqual(zeilen, [
    "- `src/ui/ziel.js:1`: `a || b` → `a && b` (überlebt)",
    "- `src/ui/ziel.js:2`: `` `t${x}` `` → ``` `` ``` (überlebt)",
    "- `src/ui/ziel.js:3`: `{ return 1; }` → `{}` (überlebt)",
  ]);
});
