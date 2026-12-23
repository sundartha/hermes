import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { alsJavaScript, umgebungVon } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const WORKFLOW = parse(CI);
const HERMES_EINGABEN = {};
const MUTANTEN_FRIST_MINUTEN = 15;
const ARTEFAKT_TESTLAUF = "testlauf-${{ matrix.teil }}";
const ABDECKUNG_DATEI = "abdeckung-${{ matrix.teil }}.json";
const ABDECKUNG_VARIABLE = "TESTABDECKUNG_DATEI";
const STELLEN_VARIABLE = "MUTANTEN_STELLEN";
const UPLOAD = "actions/upload-artifact@";
const DOWNLOAD = "actions/download-artifact@";
const POSTGRES = "./.github/actions/postgres";
const ZAEHLEN = /node tools\/pruefen\.mjs mutation --zaehlen\b/;
const SHA = "s";
const PR_NUMMER = 7;
const PROZESS_FRIST_MS = 30_000;

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function schritte(name) {
  return job(name).steps ?? [];
}

function schrittText(schritt) {
  return `${schritt.run ?? ""} ${schritt.uses ?? ""} ${JSON.stringify(schritt.env ?? {})} ${JSON.stringify(schritt.with ?? {})} ${schritt.if ?? ""}`;
}

function jobSchrittText(name) {
  return schritte(name).map(schrittText).join("\n");
}

const STATUSFUNKTION = /\b(?:always|success|failure|cancelled)\(\)/;

function laeuft(name, github, needs = {}) {
  const bedingung = job(name).if;
  const ergebnisse = Object.values(needs).map(({ result }) => result);
  const funktionen = {
    always: () => true,
    success: () => ergebnisse.every((ergebnis) => ergebnis === "success"),
    failure: () => ergebnisse.includes("failure"),
    cancelled: () => false,
    contains: (liste, wert) => (Array.isArray(liste) ? liste.includes(wert) : String(liste ?? "").includes(wert)),
    startsWith: (text, anfang) => String(text ?? "").startsWith(anfang),
    fromJSON: (text) => JSON.parse(text),
  };
  const ausdruck = bedingung === undefined ? "true" : alsJavaScript(bedingung);
  const mitStatus = STATUSFUNKTION.test(String(bedingung ?? "")) ? ausdruck : `success() && (${ausdruck})`;
  return Boolean(new Function("github", "needs", "inputs", ...Object.keys(funktionen), `return ${mitStatus};`)(github, needs, HERMES_EINGABEN, ...Object.values(funktionen)));
}

const pr = (action, zusatz = {}) => ({ event_name: "pull_request", sha: SHA, event: { action, pull_request: { number: PR_NUMMER, head: { sha: SHA } }, ...zusatz } });

const EREIGNISSE = [
  ["pull_request opened", pr("opened"), true],
  ["pull_request synchronize", pr("synchronize"), true],
  ["pull_request reopened", pr("reopened"), true],
  ["merge_group", { event_name: "merge_group", sha: SHA, event: { action: "checks_requested" } }, false],
  ["push auf master", { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} }, false],
  ["schedule", { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } }, false],
];

const ergebnis = (result) => ({ result });

function zaehlSchritt() {
  const schritt = schritte("mutanten").find((eintrag) => ZAEHLEN.test(eintrag.run ?? ""));
  assert.ok(schritt, "mutanten zählt die Mutanten mit node tools/pruefen.mjs mutation --zaehlen");
  return schritt;
}

function mutationsSchritt() {
  const schritt = schritte("mutation").find((eintrag) => /node tools\/pruefen\.mjs mutation\b/.test(eintrag.run ?? "") && !ZAEHLEN.test(eintrag.run ?? ""));
  assert.ok(schritt, "mutation startet node tools/pruefen.mjs mutation");
  return schritt;
}

test("Den Job abdeckung gibt es nicht mehr", () => {
  assert.equal(WORKFLOW.jobs.abdeckung, undefined, "ci.yml hat keinen Job abdeckung mehr, die Abdeckung misst der Job tests");
});

test("tests misst die Abdeckung nur bei einem pull_request mit Änderung unter src/ und legt abdeckung-<teil>.json in das Artefakt testlauf-<teil>", () => {
  const text = jobSchrittText("tests");
  assert.ok(text.includes(ABDECKUNG_VARIABLE), `Der Testlauf in tests misst die Abdeckung über ${ABDECKUNG_VARIABLE}`);
  assert.ok(text.includes("abdeckung-"), "Die Abdeckung landet in abdeckung-<teil>.json");
  assert.match(text, /git diff\b[^\n]*-- src\b/, "tests misst nur, wenn sich etwas unter src/ geändert hat");
  assert.match(text, /pull_request/, "tests misst nur bei einem pull_request, nicht bei merge_group");
  const uploads = schritte("tests").filter((schritt) => String(schritt.uses ?? "").startsWith(UPLOAD) && schritt.with?.name === ARTEFAKT_TESTLAUF);
  assert.ok(uploads.length > 0, `tests lädt das Artefakt ${ARTEFAKT_TESTLAUF} hoch`);
  for (const upload of uploads) {
    assert.ok(String(upload.with.path).includes(ABDECKUNG_DATEI), `Jeder Versuch, ${ARTEFAKT_TESTLAUF} hochzuladen, enthält ${ABDECKUNG_DATEI}`);
    assert.ok(String(upload.with.path).includes("dauer-${{ matrix.teil }}.json"), `Jeder Versuch, ${ARTEFAKT_TESTLAUF} hochzuladen, enthält weiter dauer-<teil>.json`);
  }
  assert.equal(job("tests")["continue-on-error"], undefined, "Der Job tests bleibt Pflicht, ohne continue-on-error auf Job-Ebene");
});

test("Der Job mutanten heißt Mutanten zählen, hat die Frist 15 Minuten und läuft bei denselben Ereignissen wie bisher abdeckung", () => {
  const mutanten = job("mutanten");
  assert.equal(mutanten.name, "Mutanten zählen", "Der Job heißt Mutanten zählen");
  assert.equal(mutanten["timeout-minutes"], MUTANTEN_FRIST_MINUTEN, `mutanten hat die Frist ${MUTANTEN_FRIST_MINUTEN} Minuten`);
  assert.equal(mutanten.strategy, undefined, "mutanten zählt in einem einzigen Job, ohne Matrix");
  for (const [name, github, erwartet] of EREIGNISSE) {
    assert.equal(laeuft("mutanten", github), erwartet, `mutanten läuft bei ${name}: ${erwartet}`);
  }
});

test("mutanten zählt nur, ohne Tests zu starten, gibt teile aus und lädt die Stellen der Mutanten hoch", () => {
  const schritt = zaehlSchritt();
  assert.match(String(job("mutanten").outputs?.teile ?? ""), new RegExp(`steps\\.${schritt.id}\\.outputs\\.teile`), "mutanten gibt teile aus dem Schritt aus, der zählt");
  for (const eintrag of schritte("mutanten")) {
    assert.doesNotMatch(eintrag.run ?? "", /\bnpm test\b/, `Schritt „${eintrag.name}“ in mutanten startet keine Tests`);
    assert.equal(Object.hasOwn(eintrag.env ?? {}, "MUTATION_ABDECKUNG"), false, `Schritt „${eintrag.name}“ in mutanten misst keine Abdeckung über MUTATION_ABDECKUNG`);
    assert.notEqual(eintrag.uses, POSTGRES, "mutanten startet kein Postgres, es läuft kein Test");
  }
  const stellen = schritt.env?.[STELLEN_VARIABLE];
  assert.ok(stellen, `Der zählende Schritt schreibt die Stellen der Mutanten nach ${STELLEN_VARIABLE}`);
  const upload = schritte("mutanten").find((eintrag) => String(eintrag.uses ?? "").startsWith(UPLOAD));
  assert.ok(upload, "mutanten lädt die Stellen der Mutanten als Artefakt hoch");
  assert.equal(upload.with?.path, stellen, `Das Artefakt enthält die Datei aus ${STELLEN_VARIABLE}`);
  assert.ok(schritte("mutanten").indexOf(upload) > schritte("mutanten").indexOf(schritt), "Das Hochladen folgt auf das Zählen");
});

test("mutation braucht tests und mutanten, nicht mehr abdeckung, und nimmt die Teile von mutanten", () => {
  const needs = [job("mutation").needs].flat();
  assert.ok(needs.includes("tests"), "mutation braucht tests, dort wird die Abdeckung gemessen");
  assert.ok(needs.includes("mutanten"), "mutation braucht mutanten");
  assert.ok(!needs.includes("abdeckung"), "mutation braucht abdeckung nicht mehr");
  assert.match(String(job("mutation").strategy?.matrix?.teil ?? ""), /fromJSON\(needs\.mutanten\.outputs\.teile\)/, "Die Teile der Mutation kommen von mutanten");
});

test("mutation läuft, wenn mutanten erfolgreich ist und tests fertig ist, grün oder rot", () => {
  const fall = (tests, mutanten, auswahl = "success") => ({ verteilung: ergebnis("success"), tests: ergebnis(tests), mutanten: ergebnis(mutanten), wiederholung: ergebnis("success"), "widget-auswahl": ergebnis(auswahl) });
  const nurNeeds = (alle) => Object.fromEntries([job("mutation").needs].flat().map((name) => [name, alle[name] ?? ergebnis("success")]));
  const FAELLE = [
    ["synchronize, alles grün", pr("synchronize"), fall("success", "success"), true],
    ["synchronize, tests rot", pr("synchronize"), fall("failure", "success"), true],
    ["synchronize, mutanten rot", pr("synchronize"), fall("success", "failure"), false],
    ["synchronize, mutanten ausgelassen", pr("synchronize"), fall("success", "skipped"), false],
    ["synchronize, widget-auswahl rot", pr("synchronize"), fall("success", "success", "failure"), false],
    ["synchronize, widget-auswahl abgebrochen", pr("synchronize"), fall("success", "success", "cancelled"), false],
    ["merge_group", { event_name: "merge_group", sha: SHA, event: { action: "checks_requested" } }, fall("success", "skipped"), false],
  ];
  for (const [name, github, needs, erwartet] of FAELLE) {
    assert.equal(laeuft("mutation", github, nurNeeds(needs)), erwartet, `mutation läuft bei ${name}: ${erwartet}`);
  }
});

test("mutation lädt die Artefakte testlauf-* dieses Laufs und die Stellen von mutanten und gibt beides an node tools/pruefen.mjs mutation", () => {
  const laden = schritte("mutation").find((schritt) => String(schritt.uses ?? "").startsWith(DOWNLOAD) && schritt.with?.pattern === "testlauf-*");
  assert.ok(laden, "mutation lädt die Artefakte testlauf-* mit Abdeckung und Dauern");
  assert.equal(laden.with["merge-multiple"], true, "Die Artefakte aller Teile landen in einem Ordner");
  const lauf = mutationsSchritt();
  assert.equal(lauf.env?.MUTATION_ABDECKUNG, laden.with.path, "node tools/pruefen.mjs mutation liest Abdeckung und Dauern aus dem Ordner der Artefakte testlauf-*");
  const hochladen = schritte("mutanten").find((schritt) => String(schritt.uses ?? "").startsWith(UPLOAD));
  assert.ok(hochladen, "mutanten lädt die Stellen hoch");
  const stellen = schritte("mutation").find((schritt) => String(schritt.uses ?? "").startsWith(DOWNLOAD) && schritt.with?.name === hochladen.with?.name);
  assert.ok(stellen, `mutation lädt das Artefakt ${hochladen.with?.name} von mutanten`);
  assert.equal(lauf.env?.[STELLEN_VARIABLE], posix.join(stellen.with.path ?? ".", posix.basename(String(hochladen.with.path))), `node tools/pruefen.mjs mutation bekommt die Stellen über ${STELLEN_VARIABLE}`);
  for (const schritt of schritte("mutation").filter((eintrag) => String(eintrag.uses ?? "").startsWith(DOWNLOAD) || /\bpruefen\.mjs mutation\b/.test(eintrag.run ?? ""))) {
    assert.equal(schritt["continue-on-error"] === true && /\bpruefen\.mjs mutation\b/.test(schritt.run ?? ""), false, `Schritt „${schritt.name}“: die Mutation selbst fängt keinen Fehler ab`);
  }
});

test("Kein Job außer tests startet den Testbestand unter test/; mutanten misst keine Abdeckung", () => {
  const erlaubt = new Set(["tests", "webtests", "widget-browser", "nachgestellter-anruf"]);
  for (const [name, eintrag] of Object.entries(WORKFLOW.jobs)) {
    for (const schritt of eintrag.steps ?? []) {
      if (/\bnpm test\b/.test(schritt.run ?? "")) assert.ok(erlaubt.has(name), `Schritt „${schritt.name}“ im Job ${name} startet npm test`);
      const altesMessen = ZAEHLEN.test(schritt.run ?? "") && Object.hasOwn(schritt.env ?? {}, "MUTATION_ABDECKUNG");
      assert.equal(altesMessen, false, `Schritt „${schritt.name}“ im Job ${name} misst die Abdeckung über den ganzen Testbestand ein zweites Mal`);
    }
  }
});

function pflichtJobsSchritt(needs) {
  const schritt = schritte("ci").find((eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(schritt, "ci hat den Schritt Alle Pflicht-Jobs erfolgreich");
  const lauf = spawnSync("bash", ["-c", schritt.run], { encoding: "utf8", timeout: PROZESS_FRIST_MS, env: { ...process.env, ...umgebungVon(schritt, { inputs: HERMES_EINGABEN, needs }), NEEDS: JSON.stringify(needs) } });
  return { status: lauf.status, ausgabe: lauf.stdout + lauf.stderr };
}

test("ci braucht weder mutanten noch mutation; ein roter oder ausgelassener Mutationsjob macht ci nicht rot, ein roter oder ausgelassener Job tests schon", () => {
  const needs = [job("ci").needs].flat();
  assert.ok(!needs.includes("mutanten"), "ci braucht mutanten nicht, die Mutation hält den Pflicht-Check nicht auf");
  assert.ok(!needs.includes("mutation"), "ci braucht mutation nicht, die Mutation hält den Pflicht-Check nicht auf");
  assert.ok(!needs.includes("abdeckung"), "ci braucht abdeckung nicht mehr");
  const alle = Object.fromEntries(needs.map((name) => [name, ergebnis("success")]));
  const ohneMutation = pflichtJobsSchritt(alle);
  assert.equal(ohneMutation.status, 0, `Ohne Ergebnis von Mutanten zählen und Mutation ist ci grün: ${ohneMutation.ausgabe}`);
  const ohneSchwere = pflichtJobsSchritt({ ...alle, wiederholung: ergebnis("skipped"), lastlauf: ergebnis("skipped") });
  assert.equal(ohneSchwere.status, 0, `Ausgelassene wiederholung und lastlauf machen ci nicht rot: ${ohneSchwere.ausgabe}`);
  for (const pflicht of ["pruefungen", "tests"]) {
    const rot = pflichtJobsSchritt({ ...alle, [pflicht]: ergebnis("failure") });
    assert.equal(rot.status, 1, `Ein roter Job ${pflicht} macht ci rot`);
    assert.match(rot.ausgabe, new RegExp(`${pflicht}: failure`), `ci nennt den roten Job ${pflicht}`);
  }
  const ohneTests = pflichtJobsSchritt({ ...alle, tests: ergebnis("skipped") });
  assert.equal(ohneTests.status, 1, "Ein ausgelassener Job tests, etwa nach einem roten Job verteilung, macht ci rot");
  assert.match(ohneTests.ausgabe, /tests: skipped/, "ci nennt den ausgelassenen Job tests");
});
