import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { arbeitsplatz, istHermesCheckout, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, GRUEN, ROT, laufendeSchritte, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const IM_AUFRUF = ["verteilung", "tests", "ci"];
const CI_DATEI_DES_AUFRUFERS = "bausystem-ci.yml";
const HOECHSTENS_TEILE = 3;
const MASCHINEN_TESTS = 12;
const FALSCHES_WERKZEUG = "FALSCHES_WERKZEUG";
const WERKZEUG_AUS_HERMES = /\$\{?RUNNER_TEMP\}?\/hermes\/tools\//;
const WERKZEUG_DES_AUFRUFERS = /\bnode\s+"?(?:\.\/)?tools\//;
const NPM_DES_AUFRUFERS = /\bnpm\s+(?:test|ci|run)\b/;
const EINGABE_IN_RUN = /\$\{\{[^}]*\binputs\./;
const WIEDERHOLTER_VERSUCH = "2";
const AUFRUF_KONTEXT = {
  github: { ...EREIGNISSE.pull_request, run_attempt: WIEDERHOLTER_VERSUCH },
  inputs: { ...AUFRUF_EINGABEN, ci_datei: CI_DATEI_DES_AUFRUFERS },
  needs: { verteilung: { result: "success", outputs: { teile: "[1]", anzahl: "1", verteilung: JSON.stringify([["maschine/a.test.mjs"]]) } } },
  matrix: { teil: 1 },
  strategy: { "job-index": 0, "job-total": 1 },
};

const plaetze = [];
after(() => {
  for (const platz of plaetze) platz.aufraeumen();
});

function aufruferRepo(dateien) {
  const platz = arbeitsplatz("ci-aufruf");
  plaetze.push(platz);
  const falsch = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(FALSCHES_WERKZEUG)}, import.meta.url);\nprocess.exit(1);\n`;
  schreibeDateien(platz.arbeit, { ...dateien, "tools/testverteilung.mjs": falsch, "tools/pruefen.mjs": falsch, "tools/ci-issues.mjs": falsch });
  const umgebung = runnerUmgebung();
  execFileSync("git", ["init", "-q"], { cwd: platz.arbeit, env: umgebung });
  execFileSync("git", ["add", "-A"], { cwd: platz.arbeit, env: umgebung });
  return platz;
}

function maschinenTests(anzahl) {
  return Object.fromEntries(Array.from({ length: anzahl }, (leer, nummer) => [`maschine/teil-${nummer}.test.mjs`, ""]));
}

function hermesKontexte() {
  return Object.values(EREIGNISSE).flatMap((github) => [GRUEN, ROT].map((status) => ({ kontext: { github: { ...github, run_attempt: WIEDERHOLTER_VERSUCH }, inputs: {} }, status })));
}

function schrittIndex(schritte, passt) {
  return schritte.findIndex(passt);
}

function pruefeZweitenCheckout(name) {
  const schritte = laufendeSchritte(WORKFLOW.jobs[name], AUFRUF_KONTEXT);
  const checkout = schrittIndex(schritte, istHermesCheckout);
  assert.ok(checkout >= 0, `Job ${name} checkt im Aufruf sundartha/hermes ein zweites Mal aus`);
  const { with: mit } = schritte[checkout];
  assert.equal(mit.ref, "${{ inputs.hermes_ref }}", `Job ${name}: der zweite Checkout nimmt den Ref aus inputs.hermes_ref`);
  assert.equal(mit["persist-credentials"], false, `Job ${name}: der zweite Checkout behält keine Zugangsdaten`);
  const pfad = String(mit.path ?? "");
  assert.ok(pfad !== "" && !pfad.startsWith("/"), `Job ${name}: der zweite Checkout liegt in einem Unterordner`);
  const verschieben = new RegExp(`\\bmv\\s+"?${pfad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"?\\s+"?\\$\\{?RUNNER_TEMP\\}?/hermes"?`);
  const mv = schrittIndex(schritte, (schritt) => verschieben.test(String(schritt.run ?? "")));
  const werkzeug = schrittIndex(schritte, (schritt) => WERKZEUG_AUS_HERMES.test(String(schritt.run ?? "")));
  const ersterCheckout = schrittIndex(schritte, (schritt) => /^actions\/checkout@/.test(String(schritt.uses ?? "")) && !istHermesCheckout(schritt));
  assert.ok(mv > checkout, `Job ${name}: der zweite Checkout wird danach nach $RUNNER_TEMP/hermes verschoben`);
  assert.ok(werkzeug > mv, `Job ${name}: ein Werkzeug läuft aus $RUNNER_TEMP/hermes/tools, erst nach dem Verschieben`);
  assert.ok(ersterCheckout < checkout, `Job ${name}: der Checkout des Aufrufers kommt vor dem zweiten Checkout`);
  for (const schritt of schritte) {
    const lauf = String(schritt.run ?? "");
    assert.doesNotMatch(lauf, WERKZEUG_DES_AUFRUFERS, `Job ${name}, Schritt „${schritt.name}“: kein Werkzeug aus dem Arbeitsordner des Aufrufers`);
    assert.doesNotMatch(lauf, NPM_DES_AUFRUFERS, `Job ${name}, Schritt „${schritt.name}“: kein npm-Skript des Aufrufers`);
    assert.ok(!String(schritt.uses ?? "").startsWith("./"), `Job ${name}, Schritt „${schritt.name}“: keine lokale Aktion aus dem Arbeitsordner des Aufrufers`);
  }
}

for (const name of IM_AUFRUF) {
  test(`Im Aufruf startet ${name} die Werkzeuge aus einem zweiten Checkout von hermes, der vorher nach $RUNNER_TEMP/hermes verschoben ist`, () => {
    pruefeZweitenCheckout(name);
  });
}

test("Kein Schritt in ci.yml setzt eine Eingabe per ${{ inputs.… }} in run ein", () => {
  for (const [name, job] of Object.entries(WORKFLOW.jobs)) {
    for (const schritt of job.steps ?? []) assert.doesNotMatch(String(schritt.run ?? ""), EINGABE_IN_RUN, `Job ${name}, Schritt „${schritt.name}“ nimmt Eingaben nur über env`);
  }
});

test("Im Kontext hermes checkt kein Schritt hermes ein zweites Mal aus und keiner nutzt $RUNNER_TEMP/hermes", () => {
  for (const [name, job] of Object.entries(WORKFLOW.jobs)) {
    for (const { kontext, status } of hermesKontexte()) {
      for (const schritt of laufendeSchritte(job, kontext, status)) {
        assert.equal(istHermesCheckout(schritt), false, `Job ${name} checkt hermes bei ${kontext.github.event_name} nicht ein zweites Mal aus`);
        assert.doesNotMatch(String(schritt.run ?? ""), /RUNNER_TEMP\}?\/hermes/, `Job ${name}, Schritt „${schritt.name}“ nutzt bei ${kontext.github.event_name} keinen zweiten Checkout`);
      }
    }
  }
});

test("Im Aufruf verteilt verteilung die Testdateien des Aufrufers nach inputs.testdateien auf höchstens inputs.teile Teile und holt die Dauern aus inputs.ci_datei", async () => {
  const dateien = maschinenTests(MASCHINEN_TESTS);
  const platz = aufruferRepo({ ...dateien, "maschine/hilfe.mjs": "", "README.md": "" });
  const kontext = { ...AUFRUF_KONTEXT, inputs: { ...AUFRUF_KONTEXT.inputs, testdateien: "maschine/**/*.test.mjs", teile: HOECHSTENS_TEILE } };
  const lauf = await jobAusfuehren(WORKFLOW, "verteilung", { kontext, platz });
  assert.equal(existsSync(join(platz.arbeit, FALSCHES_WERKZEUG)), false, "Kein Werkzeug aus dem Arbeitsordner des Aufrufers lief");
  assert.equal(lauf.rot, false, `verteilung ist im Aufruf grün: ${lauf.gelaufen.map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`).join("\n")}`);
  const teile = JSON.parse(lauf.ausgaben.teile || "[]");
  const verteilung = JSON.parse(lauf.ausgaben.verteilung || "[]");
  assert.ok(teile.length > 0 && teile.length <= HOECHSTENS_TEILE, `verteilung meldet 1 bis ${HOECHSTENS_TEILE} Teile, erhalten ${lauf.ausgaben.teile}`);
  assert.deepEqual(verteilung.flat().sort(), Object.keys(dateien).sort(), "Genau die Testdateien des Musters sind verteilt");
  assert.match(lauf.ghAufrufe, new RegExp(`actions/workflows/${CI_DATEI_DES_AUFRUFERS.replace(".", "\\.")}/runs`), "Die Dauern kommen aus den Läufen von inputs.ci_datei");
  assert.doesNotMatch(lauf.ghAufrufe, /actions\/workflows\/ci\.yml\//, "Im Aufruf werden nicht die Läufe von ci.yml gelesen");
});

test("Im Aufruf ist verteilung rot und meldet keine Teile, wenn inputs.testdateien keine Datei trifft", async () => {
  const platz = aufruferRepo({ ...maschinenTests(1), "README.md": "" });
  const kontext = { ...AUFRUF_KONTEXT, inputs: { ...AUFRUF_KONTEXT.inputs, testdateien: "nirgends/**/*.test.mjs" } };
  const lauf = await jobAusfuehren(WORKFLOW, "verteilung", { kontext, platz });
  assert.ok(lauf.gelaufen.some(({ schritt }) => istHermesCheckout(schritt)), "verteilung läuft im Aufruf mit dem zweiten Checkout");
  assert.equal(lauf.rot, true, "Ein Muster ohne Treffer macht verteilung rot");
  assert.ok(["", "[]"].includes(lauf.ausgaben.teile), `verteilung meldet keine Teile, erhalten ${lauf.ausgaben.teile}`);
});

test("Im Aufruf erfasst ci die Wackler mit ci-issues.mjs aus dem zweiten Checkout und CI_DATEI aus inputs.ci_datei", () => {
  const schritte = laufendeSchritte(WORKFLOW.jobs.ci, AUFRUF_KONTEXT);
  const wackler = schritte.filter((schritt) => /ci-issues\.mjs"?\s+--wackler\b/.test(String(schritt.run ?? "")));
  assert.equal(wackler.length, 1, "Im Aufruf erfasst genau ein Schritt die Wackler");
  assert.match(wackler[0].run, WERKZEUG_AUS_HERMES, "Die Wackler erfasst ci-issues.mjs aus $RUNNER_TEMP/hermes");
  assert.equal(umgebungVon(wackler[0], AUFRUF_KONTEXT).CI_DATEI, CI_DATEI_DES_AUFRUFERS, "CI_DATEI kommt aus inputs.ci_datei");
});
