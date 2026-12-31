import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { arbeitsplatz, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, GRUEN, ROT, auswerten, laeuft, runnerUmgebung, textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const { tests: TESTS, ci: SAMMELJOB } = WORKFLOW.jobs;
const HERMES = {};
const GELOESCHT = null;
const UPLOAD = "actions/upload-artifact@";
const KENNZEICHEN = "tests-auswahl";
const LEER = "export {};\n";
const CODE = "export const minuten = 1;\nexport const sekunden = 60;\n";

const BESTAND = {
  ".gitignore": "node_modules\n",
  "package.json": '{ "type": "module" }\n',
  "apps/web/test/seite.test.js": LEER,
  "notizen/heute.md": "Notiz\n",
  "src/x.ts": CODE,
  "test/a-hilfe.js": LEER,
  "test/a.test.js": 'import "./a-hilfe.js";\n',
  "test/b.test.js": 'import "../src/x.ts";\n',
  "test/gemeinsam/widget-im-rahmen.js": LEER,
  "test/widget.test.js": 'import "./gemeinsam/widget-im-rahmen.js";\n',
};
const ALLE_HERMES_TESTS = ["test/a.test.js", "test/b.test.js"];

const VIELE = 3000;

function vieleTestdateien(ordner) {
  const pfade = Array.from({ length: VIELE }, (_, nummer) => `${ordner}/anruf-endet-wenn-der-kunde-auflegt-${nummer}.test.js`);
  return Object.fromEntries(pfade.map((pfad) => [pfad, LEER]));
}

const NUTZER_DER_HILFE = ["test/a.test.js", "test/nutzt-hilfe-1.test.js", "test/nutzt-hilfe-2.test.js", "test/nutzt-hilfe-3.test.js", "test/nutzt-hilfe-4.test.js"];
const OHNE_HILFE = ["test/b.test.js", ...Array.from({ length: 94 }, (_, nummer) => `test/ohne-hilfe-${nummer}.test.js`)];
const HUNDERT_TESTS = {
  ...BESTAND,
  ...Object.fromEntries(OHNE_HILFE.slice(1).map((pfad) => [pfad, LEER])),
  ...Object.fromEntries(NUTZER_DER_HILFE.map((pfad) => [pfad, 'import "./a-hilfe.js";\n'])),
};

const HILFE_GEAENDERT = { "test/a-hilfe.js": "export const neu = 1;\n" };
const HERMES_CODE_GEAENDERT = { "src/x.ts": "export const minuten = 2;\n" };
const NOTIZ_GEAENDERT = { "notizen/heute.md": "Neue Notiz\n" };

function git(ordner, ...argumente) {
  const befehl = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente];
  return execFileSync("git", befehl, { cwd: ordner, env: runnerUmgebung(), encoding: "utf8" });
}

function speichern(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    if (inhalt === GELOESCHT) rmSync(join(ordner, pfad));
    else schreibeDateien(ordner, { [pfad]: inhalt });
  }
  git(ordner, "add", "-A");
  git(ordner, "commit", "-q", "-m", "Stand");
}

function probe(t, ...staende) {
  const platz = arbeitsplatz("ci-test-auswahl");
  t.after(platz.aufraeumen);
  cpSync(join(WURZEL, "tools"), join(platz.arbeit, "tools"), { recursive: true });
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(platz.arbeit, ".dependency-cruiser.cjs"));
  symlinkSync(join(WURZEL, "node_modules"), join(platz.arbeit, "node_modules"));
  git(platz.arbeit, "init", "-q");
  for (const stand of staende) speichern(platz.arbeit, stand);
  return platz;
}

function dauernBereitlegen({ runnerTemp }, dauern) {
  schreibeDateien(runnerTemp, { "dauern/testlauf-1/dauer-1.json": JSON.stringify(dauern) });
}

function jeDatei(dateien, ms) {
  return Object.fromEntries(dateien.map((datei) => [datei, ms]));
}

function gestarteteTeile(kontext) {
  const teile = auswerten(TESTS.strategy.matrix.teil, kontext);
  const { outputs } = kontext.needs.verteilung;
  const verteilung = JSON.parse(outputs.verteilung);
  return teile.map((_, index) => verteilung[index]);
}

function testsNach(kontext, verteilungRot) {
  if (!laeuft(TESTS.if, kontext, verteilungRot ? ROT : GRUEN)) return { result: "skipped", teile: [] };
  const teile = gestarteteTeile(kontext);
  return { result: teile.length === 0 ? "failure" : "success", teile };
}

function laedtHoch({ uses }) {
  return String(uses ?? "").startsWith(UPLOAD);
}

function entstandeneArtefakte(gelaufen, kontext, arbeit) {
  const dateiVon = ({ schritt }) => textMitAusdruecken(schritt.with.path, kontext).trim();
  const uploads = gelaufen.filter(({ schritt, status }) => status === 0 && laedtHoch(schritt));
  const mitInhalt = uploads.filter((upload) => existsSync(resolve(arbeit, dateiVon(upload))));
  return mitInhalt.map(({ schritt }) => textMitAusdruecken(schritt.with.name, kontext));
}

async function ciLaufMitTeilen(platz, { ereignis = "pull_request", inputs = HERMES, aktionScheitert } = {}) {
  const kontext = { github: EREIGNISSE[ereignis], inputs, runner: { temp: platz.runnerTemp } };
  const verteilung = await jobAusfuehren(WORKFLOW, "verteilung", { kontext, platz, aktionScheitert });
  const ergebnisse = { verteilung: { result: verteilung.rot ? "failure" : "success", outputs: verteilung.ausgaben } };
  const { result, teile } = testsNach({ ...kontext, needs: ergebnisse }, verteilung.rot);
  ergebnisse.tests = { result, outputs: {} };
  const needs = Object.fromEntries(SAMMELJOB.needs.map((name) => [name, ergebnisse[name] ?? { result: "success", outputs: {} }]));
  const ci = await jobAusfuehren(WORKFLOW, "ci", { kontext: { ...kontext, needs }, platz });
  const protokoll = [...verteilung.gelaufen, ...ci.gelaufen].map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`).join("\n");
  const artefakte = entstandeneArtefakte(verteilung.gelaufen, kontext, platz.arbeit);
  return { tests: result, teile, ci: ci.rot ? "rot" : "grün", artefakte, protokoll };
}

async function ciLauf(platz, optionen) {
  const { tests, teile, ci, protokoll } = await ciLaufMitTeilen(platz, optionen);
  return { tests, dateien: teile.flat().sort(), ci, protokoll };
}

async function schlangenLauf(platz, optionen) {
  const { teile, ...lauf } = await ciLaufMitTeilen(platz, { ...optionen, ereignis: "merge_group" });
  return { ...lauf, dateien: teile.flat().sort() };
}

for (const { name, aenderung, laufen } of [
  { name: "Ändert ein PR nur eine Hilfe, startet der Job Tests genau die Testdatei, die sie importiert", aenderung: HILFE_GEAENDERT, laufen: ["test/a.test.js"] },
  { name: "Löscht ein PR eine Hilfe, startet der Job Tests die Testdatei, die sie noch importiert", aenderung: { "test/a-hilfe.js": GELOESCHT }, laufen: ["test/a.test.js"] },
  { name: "Ändert ein PR Hermes-Code, startet der Job Tests alle Hermes-Tests", aenderung: { "src/x.ts": "export const minuten = 2;\n" }, laufen: ALLE_HERMES_TESTS },
  { name: "Verschiebt ein PR eine Datei aus src/ nach test/, startet der Job Tests alle Hermes-Tests", aenderung: { "src/x.ts": GELOESCHT, "test/x.ts": CODE }, laufen: ALLE_HERMES_TESTS },
]) {
  test(name, async (t) => {
    const { protokoll, ...lauf } = await ciLauf(probe(t, BESTAND, aenderung));
    assert.deepEqual(lauf, { tests: "success", dateien: laufen, ci: "grün" }, protokoll);
  });
}

for (const { name, aenderung } of [
  { name: "Ändert ein PR nur einen Text, den kein Test erreicht, startet kein Job Tests, und CI ist grün", aenderung: NOTIZ_GEAENDERT },
  { name: "Erreicht ein PR nur einen Widget-Browsertest, startet kein Job Tests, denn der hat seinen eigenen Job, und CI ist grün", aenderung: { "test/gemeinsam/widget-im-rahmen.js": "export const neu = 1;\n" } },
]) {
  test(name, async (t) => {
    const { protokoll, ...lauf } = await ciLauf(probe(t, BESTAND, aenderung));
    assert.deepEqual(lauf, { tests: "skipped", dateien: [], ci: "grün" }, protokoll);
  });
}

for (const { name, aenderung, ereignis, jobs, dateien } of [
  { name: "Erreicht ein PR 5 von 100 gleich langen Testdateien, startet der Job Tests zweimal, und jede der 5 läuft genau einmal", aenderung: HILFE_GEAENDERT, ereignis: "pull_request", jobs: 2, dateien: NUTZER_DER_HILFE },
  { name: "Ändert ein PR Hermes-Code, startet der Job Tests für 100 Testdateien 40-mal", aenderung: { "src/x.ts": "export const minuten = 2;\n" }, ereignis: "pull_request", jobs: 40, dateien: [...NUTZER_DER_HILFE, ...OHNE_HILFE] },
  { name: "Erreicht ein PR in der Merge-Schlange 5 von 100 gleich langen Testdateien, startet der Job Tests zweimal, und jede der 5 läuft genau einmal", aenderung: HILFE_GEAENDERT, ereignis: "merge_group", jobs: 2, dateien: NUTZER_DER_HILFE },
  { name: "Ändert ein PR in der Merge-Schlange Hermes-Code, startet der Job Tests für 100 Testdateien 40-mal", aenderung: HERMES_CODE_GEAENDERT, ereignis: "merge_group", jobs: 40, dateien: [...NUTZER_DER_HILFE, ...OHNE_HILFE] },
]) {
  test(name, async (t) => {
    const platz = probe(t, HUNDERT_TESTS, aenderung);
    dauernBereitlegen(platz, jeDatei([...NUTZER_DER_HILFE, ...OHNE_HILFE], 1000));
    const { teile, ci, protokoll } = await ciLaufMitTeilen(platz, { ereignis });
    assert.deepEqual({ jobs: teile.length, dateien: teile.flat().sort(), ci }, { jobs, dateien: [...dateien].sort(), ci: "grün" }, protokoll);
  });
}

test("Erreicht ein PR eine lange und vier neue Testdateien, zählen die neuen so viel wie eine übliche Testdatei, und die lange läuft allein", async (t) => {
  const platz = probe(t, HUNDERT_TESTS, HILFE_GEAENDERT);
  dauernBereitlegen(platz, { ...jeDatei(OHNE_HILFE, 1000), "test/a.test.js": 3000 });
  const { teile, protokoll } = await ciLaufMitTeilen(platz);
  const mitDerLangen = teile.find((teil) => teil.includes("test/a.test.js"));
  assert.deepEqual({ jobs: teile.length, mitDerLangen }, { jobs: 3, mitDerLangen: ["test/a.test.js"] }, protokoll);
});

for (const { name, staende, tests, dateien, artefakte } of [
  { name: "Ändert ein PR nur eine Hilfe, läuft in der Merge-Schlange nur die Testdatei, die sie importiert, und der Lauf ist als Auswahl gekennzeichnet", staende: [HILFE_GEAENDERT], tests: "success", dateien: ["test/a.test.js"], artefakte: [KENNZEICHEN] },
  { name: "Ändert ein PR Hermes-Code, laufen in der Merge-Schlange alle Hermes-Tests, und der Lauf ist nicht gekennzeichnet", staende: [HERMES_CODE_GEAENDERT], tests: "success", dateien: ALLE_HERMES_TESTS, artefakte: [] },
  { name: "Ändert der PR davor in der Merge-Schlange Hermes-Code und der eigene nur eine Hilfe, läuft nur, was der eigene erreicht", staende: [HERMES_CODE_GEAENDERT, HILFE_GEAENDERT], tests: "success", dateien: ["test/a.test.js"], artefakte: [KENNZEICHEN] },
  { name: "Erreicht ein PR keinen Test, startet in der Merge-Schlange kein Job Tests, CI ist grün, und der Lauf ist als Auswahl gekennzeichnet", staende: [NOTIZ_GEAENDERT], tests: "skipped", dateien: [], artefakte: [KENNZEICHEN] },
  { name: "Erreicht ein PR ohne Hermes-Code alle Hermes-Tests, ist sein Lauf in der Merge-Schlange nicht gekennzeichnet", staende: [{ "test/a.test.js": LEER, "test/b.test.js": LEER }], tests: "success", dateien: ALLE_HERMES_TESTS, artefakte: [] },
]) {
  test(name, async (t) => {
    const { protokoll, ...lauf } = await schlangenLauf(probe(t, BESTAND, ...staende));
    assert.deepEqual(lauf, { tests, dateien, ci: "grün", artefakte }, protokoll);
  });
}

test("Am PR ist ein Lauf mit Auswahl nicht gekennzeichnet, denn nur Läufe der Merge-Schlange werden gezählt", async (t) => {
  const { artefakte, protokoll } = await ciLaufMitTeilen(probe(t, BESTAND, HILFE_GEAENDERT));
  assert.deepEqual(artefakte, [], protokoll);
});

test("Lässt sich das Kennzeichen eines Laufs mit Auswahl nicht hochladen, ist CI in der Merge-Schlange rot, sonst zählte er als Lauf mit allen Tests", async (t) => {
  const { ci, protokoll } = await schlangenLauf(probe(t, BESTAND, HILFE_GEAENDERT), { aktionScheitert: laedtHoch });
  assert.equal(ci, "rot", protokoll);
});

test("Wird ein Lauf mit Auswahl in der Merge-Schlange wiederholt, ersetzt er sein Kennzeichen, und CI ist grün", async (t) => {
  const nameVergeben = (schritt) => laedtHoch(schritt) && schritt.with.overwrite !== true;
  const { ci, artefakte, protokoll } = await schlangenLauf(probe(t, BESTAND, HILFE_GEAENDERT), { aktionScheitert: nameVergeben });
  assert.deepEqual({ ci, artefakte }, { ci: "grün", artefakte: [KENNZEICHEN] }, protokoll);
});

test("Ruft ein anderes Repo die CI in seiner Merge-Schlange auf, laufen alle seine Tests ohne Kennzeichen, auch wenn nur eine Hilfe geändert ist", async (t) => {
  const inputs = { ...AUFRUF_EINGABEN, testdateien: "test/*.test.js" };
  const { protokoll, ...lauf } = await schlangenLauf(probe(t, BESTAND, HILFE_GEAENDERT), { inputs });
  assert.deepEqual(lauf, { tests: "success", dateien: ["test/a.test.js", "test/b.test.js", "test/widget.test.js"], ci: "grün", artefakte: [] }, protokoll);
});

test("Sind alle Jobs grün, ist CI auch bei je 3000 zusätzlichen Hermes- und Website-Testdateien grün", async (t) => {
  const viele = { ...vieleTestdateien("test/anrufe"), ...vieleTestdateien("apps/web/test") };
  const platz = probe(t, { ...BESTAND, ...viele }, HERMES_CODE_GEAENDERT);
  const lauf = await ciLauf(platz, { ereignis: "merge_group" }).catch((fehler) => ({ dateien: [], ci: `startet nicht: ${fehler.message}` }));
  assert.deepEqual({ ci: lauf.ci, hermesTests: lauf.dateien.length }, { ci: "grün", hermesTests: 3002 }, lauf.protokoll);
});

test("Ruft ein anderes Repo die CI an seinem PR auf, laufen alle seine Tests, auch wenn nur eine Hilfe geändert ist", async (t) => {
  const inputs = { ...AUFRUF_EINGABEN, testdateien: "test/*.test.js" };
  const { protokoll, ...lauf } = await ciLauf(probe(t, BESTAND, HILFE_GEAENDERT), { inputs });
  assert.deepEqual(lauf, { tests: "success", dateien: ["test/a.test.js", "test/b.test.js", "test/widget.test.js"], ci: "grün" }, protokoll);
});

for (const { wo, ereignis } of [
  { wo: "am PR", ereignis: "pull_request" },
  { wo: "in der Merge-Schlange", ereignis: "merge_group" },
]) {
  test(`Kennt Git ${wo} den Stand vor der Änderung nicht, ist CI rot und nennt die gescheiterte Verteilung`, async (t) => {
    const { tests, ci, protokoll } = await ciLauf(probe(t, BESTAND), { ereignis });
    assert.deepEqual({ tests, ci }, { tests: "skipped", ci: "rot" }, `Ohne Vergleich weiß niemand, welche Tests nötig sind:\n${protokoll}`);
    assert.match(protokoll, /verteilung: failure/);
  });
}

test("Löscht ein PR alle Hermes-Tests, ist CI rot und nennt die gescheiterte Verteilung", async (t) => {
  const { tests, ci, protokoll } = await ciLauf(probe(t, BESTAND, { "test/a.test.js": GELOESCHT, "test/b.test.js": GELOESCHT }));
  assert.deepEqual({ tests, ci }, { tests: "skipped", ci: "rot" }, `Ein Repo ohne Hermes-Tests ist ein Fehler, keine leere Auswahl:\n${protokoll}`);
  assert.match(protokoll, /verteilung: failure/);
});

test("Gibt es Dauern, nur keine für die ausgewählte Testdatei, warnt die Verteilung nicht", async (t) => {
  const { arbeit, runnerTemp } = probe(t, BESTAND, HILFE_GEAENDERT);
  schreibeDateien(runnerTemp, { "dauer-1.json": '{ "test/b.test.js": 1000 }' });
  const befehl = [process.execPath, "tools/testverteilung.mjs", "verteilen", "--basis", "HEAD^1", "--dauern", runnerTemp];
  const { status, stdout, stderr } = await skriptLauf("testverteilung.mjs verteilen", befehl, { cwd: arbeit, env: runnerUmgebung() });
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: '[["test/a.test.js"]]\n', stderr: "" });
});
