import assert from "node:assert/strict";
import { test } from "node:test";

import { ladeCiIssues } from "../helpers/ci-issues-laden.mjs";
import { mitProbe, mutation, TESTLAUF, werkzeugLauf, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const ciIssues = await ladeCiIssues();
const VORHER = { "src/ui/ziel.js": "globalThis.a = 1;\n", "test/verweis.test.js": "" };
const EIN_FEHLER = { "src/ui/ziel.js": "globalThis.geaendert = true;\n" };

test("Ohne Teilangabe zählt der Lauf jeden Mutanten als ein einziger Teil", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: EIN_FEHLER }, async (probe) => {
    const { stdout, status } = await mutation(probe);
    assert.match(stdout, /### Mutation 1\/1 auf den geänderten Zeilen/);
    assert.match(stdout, /0 von 1 Mutanten getötet, 1 nicht getötet\b/, "Die Zählzeile nennt getötete und nicht getötete Mutanten, keine Begründung");
    assert.doesNotMatch(stdout, /NaN/);
    assert.equal(status, 1);
  });
});

test("Ein Lauf ohne geänderte Zeilen meldet sich als leer und nennt keine Zählung", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: {} }, async (probe) => {
    const { stdout, status } = await werkzeugLauf(probe, ["mutation"]);
    assert.match(stdout, /Leerer Lauf: keine Mutanten auf geänderten Zeilen unter src\/, nichts geprüft\./);
    assert.doesNotMatch(stdout, /0 von 0|NaN/);
    assert.equal(status, 0);
  });
});

test("Ein leerer Teil nennt seine Nummer aus der CI-Angabe", ZEITGRENZE, async () => {
  await mitProbe({ vorher: VORHER, nachher: {} }, async (probe) => {
    const { stdout } = await werkzeugLauf(probe, ["mutation"], { umgebung: { TEIL: "1", TEILE: "2" } });
    assert.match(stdout, /### Mutation 2\/2 auf den geänderten Zeilen/);
  });
});

test("Eine im PR geänderte Testdatei steht in der Planzeile vor allen, die unverändert sind", ZEITGRENZE, async () => {
  await mitProbe({ vorher: { ...VORHER, "test/a-alt.test.js": "", "test/z-neu.test.js": "" }, nachher: { ...EIN_FEHLER, "test/z-neu.test.js": "// geändert\n" } }, async (probe) => {
    const { stdout } = await mutation(probe);
    assert.match(stdout, /src\/ui\/ziel\.js:1-1: 0 von 3 Testdateien mit Abdeckung, zuerst die im PR geänderten: test\/z-neu\.test\.js\n/);
  });
});

test("Ein Mutant, bei dem eine Testdatei als Basis rot ausgeschlossen wurde, bekommt in der Ausgabe eine Zeile „Basis rot …“", ZEITGRENZE, async () => {
  await mitProbe({ vorher: { ...VORHER, [TESTLAUF]: "process.exitCode = 1;\n" }, nachher: EIN_FEHLER }, async (probe) => {
    const zeilen = (await mutation(probe)).stdout.split("\n");
    const eigene = zeilen.findIndex((zeile) => zeile.startsWith("src/ui/ziel.js:1/0 "));
    assert.match(zeilen[eigene], / → nicht zu Ende geprüft, 0 von 1 Tests, 1 ausgeschlossen, weil schon ohne Fehler rot {2}\(\d+ s, 3 Läufe\)$/);
    assert.equal(zeilen[eigene + 1], "Basis rot: test/verweis.test.js war bei src/ui/ziel.js:1/0 zweimal ohne Mutant rot und ist für den Rest des Jobs ausgeschlossen");
  });
});

const QUELLE_MIT_SONDERZEICHEN = ["export const oder = (a, b) => a || b;", "export const text = (x) => `t${x}`;", "export function eins() {", "  return 1;", "}", ""].join("\n");

async function issueNachMerge(log) {
  const angelegt = [];
  const antworten = {
    "/pulls/101": { number: 101, body: null, merged_at: "2026-12-10T12:00:00Z", base: { ref: "master" }, head: { sha: "a1" }, html_url: "https://github.com/sundartha/hermes/pull/101" },
    "/actions/workflows/ci.yml/runs": { workflow_runs: [{ id: 201, created_at: "2026-12-10T10:00:00Z", html_url: "https://github.com/sundartha/hermes/actions/runs/201" }] },
    "/actions/runs/201/jobs": { jobs: [{ id: 1, name: "Mutation 1/1", status: "completed", conclusion: "failure" }] },
  };
  const github = {
    lesen: async (pfad) => antworten[pfad.split("?")[0]],
    alleSeiten: async () => [],
    log: async () => log,
    senden: async (pfad, methode, koerper) => {
      if (pfad === "/issues" && methode === "POST") angelegt.push(koerper);
      return { number: 901 };
    },
  };
  await ciIssues.mutationNachMerge(github, { GITHUB_EVENT_NAME: "pull_request", PR_NUMMER: "101", GITHUB_RUN_ID: "201", GITHUB_REPOSITORY: "sundartha/hermes" });
  assert.equal(angelegt.length, 1, "Alle unbemerkten Fehler ergeben genau ein Issue");
  return angelegt[0].body;
}

test("Das Issue zeigt zu jedem Fehler den ursprünglichen und den geänderten Code, auch mit senkrechten Strichen, Backticks und Umbrüchen", ZEITGRENZE, async () => {
  const { stdout } = await mitProbe({ vorher: VORHER, nachher: { "src/ui/ziel.js": QUELLE_MIT_SONDERZEICHEN } }, (probe) => mutation(probe));
  const zeilen = (await issueNachMerge(stdout)).split("\n").filter((zeile) => zeile.includes("src/ui/ziel.js"));
  assert.deepEqual(zeilen, [
    "- `src/ui/ziel.js:1`: `(a, b) => a || b` → `() => undefined` (überlebt); `a || b` → `true` (überlebt); `a || b` → `false` (überlebt); `a || b` → `a && b` (überlebt)",
    "- `src/ui/ziel.js:2`: `` (x) => `t${x}` `` → `() => undefined` (überlebt); `` `t${x}` `` → ``` `` ``` (überlebt)",
    "- `src/ui/ziel.js:3`: `{ return 1; }` → `{}` (überlebt)",
  ]);
});
