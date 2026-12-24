import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { mutationUrteil } from "../../tools/pruefen.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = parse(readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8"));
const ENTFALLENE_BEFEHLE = ["node tools/pruefen.mjs fehlerfall-pflicht", "node tools/pruefen.mjs rotprobe-ausnahmen"];
const ARBEITSBAUM_ANLEGEN = /git\s+worktree\s+add/;

const mutant = (schluessel, ergebnis, test) => ({ schluessel, mutation: "StringLiteral: \"\"", ergebnis, ...(test === undefined ? {} : { test }) });

function urteil(mutanten, { rotprobeGruen } = {}) {
  const zusammenfassung = join(mkdtempSync(join(tmpdir(), "mutation-ohne-rotprobe-")), "zusammenfassung.md");
  const namen = ["GITHUB_STEP_SUMMARY", "TEIL", "TEILE", "ROTPROBE_GRUEN"];
  const vorher = Object.fromEntries(namen.map((name) => [name, process.env[name]]));
  for (const name of namen) delete process.env[name];
  Object.assign(process.env, { GITHUB_STEP_SUMMARY: zusammenfassung, TEIL: "0", TEILE: "1" });
  if (rotprobeGruen !== undefined) process.env.ROTPROBE_GRUEN = rotprobeGruen;
  const log = console.log;
  console.log = () => {};
  try {
    const gruen = mutationUrteil(mutanten, 1);
    return { gruen, ausgabe: readFileSync(zusammenfassung, "utf8") };
  } finally {
    console.log = log;
    for (const [name, wert] of Object.entries(vorher)) wert === undefined ? delete process.env[name] : (process.env[name] = wert);
  }
}

const alleSchritte = () => Object.entries(CI.jobs).flatMap(([name, job]) => (job.steps ?? []).map((schritt) => ({ job: name, schritt })));

test("Kein Schritt der CI ruft die Fehlerfall-Pflicht oder die Rotprobe-Ausnahmen auf", () => {
  for (const { job, schritt } of alleSchritte()) {
    for (const befehl of ENTFALLENE_BEFEHLE) {
      assert.ok(!(schritt.run ?? "").includes(befehl), `Schritt „${schritt.name}“ im Job ${job} ruft ${befehl} auf; die Prüfung entfällt in der CI`);
    }
  }
});

test("Kein Schritt der CI startet neue Tests in einem Arbeitsbaum des Basis-Commits", () => {
  for (const { job, schritt } of alleSchritte()) {
    assert.ok(!ARBEITSBAUM_ANLEGEN.test(schritt.run ?? ""), `Schritt „${schritt.name}“ im Job ${job} legt einen Arbeitsbaum an; die Rotprobe gegen die Basis entfällt in der CI`);
  }
});

test("Die Mutation wartet nur auf die Tests mit Messung und das Zählen der Mutanten und bekommt keine Liste auf master grüner Tests", () => {
  const job = CI.jobs.mutation;
  assert.deepEqual([job.needs].flat().sort(), ["mutanten", "tests", "widget-auswahl"], "Die Mutation wartet nur auf tests, mutanten und widget-auswahl, nicht auf Rotprobe oder Wiederholung");
  for (const schritt of job.steps) {
    assert.equal(Object.hasOwn(schritt.env ?? {}, "ROTPROBE_GRUEN"), false, `Schritt „${schritt.name}“ der Mutation setzt ROTPROBE_GRUEN`);
  }
});

test("Alle Mutanten getötet: die Mutation ist grün, auch mit ROTPROBE_GRUEN in der Umgebung", () => {
  const { gruen } = urteil([mutant("src/a.js:94/1", "getötet", "test/x.test.js")], { rotprobeGruen: "test/x.test.js" });
  assert.equal(gruen, true, "Eine auf master grüne Testdatei macht die Mutation nicht mehr rot");
});

test("Ein Eintrag „wird getötet von“ mit fremdem Schlüssel macht die Mutation nicht rot und erzeugt keine Rot-Zeile", () => {
  const { gruen, ausgabe } = urteil([mutant("src/a.js:94/1", "getötet", "test/x.test.js")]);
  assert.equal(gruen, true, "Ein getöteter Mutant wird nicht gegen andere Schlüssel geprüft");
  assert.deepEqual(ausgabe.split("\n").filter((zeile) => zeile.startsWith("Rot:")), [], "Die Ausgabe enthält keine Zeile „Rot:“");
});

test("Ein überlebender Mutant bleibt rot, auch mit einer Begründung von mindestens 20 Zeichen im PR-Text", () => {
  const ueberlebt = [mutant("src/a.js:10/1", "überlebt")];
  const begruendung = "## Überlebende Mutanten\n\n- `src/a.js:10/1`: äquivalent, der Wert wird nie gelesen\n";
  const vorher = process.env.PR_TEXT;
  process.env.PR_TEXT = begruendung;
  try {
    assert.equal(urteil(ueberlebt).gruen, false, "Ein überlebender Mutant bleibt rot, auch mit einer Begründung von mindestens 20 Zeichen im PR-Text");
  } finally {
    if (vorher === undefined) delete process.env.PR_TEXT;
    else process.env.PR_TEXT = vorher;
  }
  assert.equal(urteil(ueberlebt).gruen, false);
});
