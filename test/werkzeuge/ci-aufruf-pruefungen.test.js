import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { arbeitsplatz, istHermesCheckout, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { AUFRUF_EINGABEN, EREIGNISSE, GRUEN, ROT, laufendeSchritte, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("ci.yml");
const AUFRUF_EREIGNISSE = ["pull_request", "merge_group"];
const HERMES_PRUEFSCHRITTE = [
  "Node 22 und npm ci",
  "Secret-Scan (gitleaks)",
  "Lint (ESLint mit den Hermes-Regeln)",
  "Eingefrorene Bestände wachsen nicht",
  "Typprüfung",
  "Architektur (dependency-cruiser)",
  "Pflicht-Einstellungen (Liste, Code, .env.example)",
  "Alarmregeln und Anleitungen",
  "npm audit",
  "Lieferkette (Mindestalter neuer Paketversionen)",
  "Migrationen (Squawk)",
  "Umbenennung .js→.ts (nur Typen ergänzt)",
];
const HERMES_SEMGREP_SCHRITT = "Semgrep auf den geänderten Dateien";
const LINT_PROTOKOLL = "lint-lief.txt";
const TYP_PROTOKOLL = "typ-lief.txt";
const LINT_BEFEHL = `echo lint > ${LINT_PROTOKOLL}`;
const TYP_BEFEHL = `echo typ > ${TYP_PROTOKOLL}`;
const ROTER_BEFEHL = "exit 3";
const AUFRUF_NPM_AKTION = "./.hermes/.github/actions/node-npm-ci";
const SETUP_NODE = /^actions\/setup-node@/;
const MIT_NPM_JOBS = ["pruefungen", "verteilung", "tests"];
const WERKZEUG_DES_AUFRUFERS = /\bnode\s+"?(?:\.\/)?tools\//;
const NPM_DES_AUFRUFERS = /\bnpm\s+(?:test|ci|run)\b/;
const VERSCHIEBEN = /\bmv\s+"?\.hermes"?\s+"?\$\{?RUNNER_TEMP\}?\/hermes"?/;
const ALLE_SCHALTER = { mit_gitleaks: true, mit_semgrep: true, mit_npm: true, lint_befehl: LINT_BEFEHL, typ_befehl: TYP_BEFEHL };

const plaetze = [];
after(() => {
  for (const platz of plaetze) platz.aufraeumen();
});

function aufrufKontext(ereignis, eingaben = {}) {
  return {
    github: EREIGNISSE[ereignis],
    inputs: { ...AUFRUF_EINGABEN, ...eingaben },
    needs: { verteilung: { result: "success", outputs: { teile: "[1]", anzahl: "1", verteilung: JSON.stringify([["maschine/a.test.mjs"]]) } } },
    matrix: { teil: 1 },
    strategy: { "job-index": 0, "job-total": 1 },
  };
}

function laufendeNamen(job, kontext) {
  return [GRUEN, ROT].flatMap((status) => laufendeSchritte(WORKFLOW.jobs[job], kontext, status).map((schritt) => schritt.name));
}

function index(schritte, passt) {
  return schritte.findIndex(passt);
}

function aufruferRepo() {
  const platz = arbeitsplatz("ci-aufruf-pruefungen");
  plaetze.push(platz);
  schreibeDateien(platz.arbeit, { "README.md": "eins\n", "maschine/a.mjs": "export const a = 1;\n" });
  const git = (...argumente) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: platz.arbeit, env: runnerUmgebung(), encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "basis");
  schreibeDateien(platz.arbeit, { "README.md": "zwei\n" });
  git("commit", "-q", "-am", "kopf");
  return platz;
}

function ausgaben(lauf) {
  return lauf.gelaufen.map(({ schritt, status, ausgabe }) => `${schritt.name} (${status}): ${ausgabe}`).join("\n");
}

async function pruefungenAusfuehren(eingaben) {
  const namen = laufendeNamen("pruefungen", aufrufKontext("pull_request", eingaben));
  const hermesImAufruf = HERMES_PRUEFSCHRITTE.filter((name) => namen.includes(name));
  assert.deepEqual(hermesImAufruf, [], "Im Aufruf läuft in pruefungen kein hermes-Prüfschritt, nur die Schritte des Aufrufs");
  const platz = aufruferRepo();
  const lauf = await jobAusfuehren(WORKFLOW, "pruefungen", { kontext: aufrufKontext("pull_request", eingaben), platz });
  return { platz, lauf, lief: (datei) => existsSync(join(platz.arbeit, datei)) };
}

test("Im Aufruf laufen in pruefungen die hermes-Schritte Bestände, Architektur, Katalog, Einstellungen, Alarmregeln, Audit, Lieferkette, Migrationen, Umbenennung, Lint und Typen von hermes nie", () => {
  for (const ereignis of AUFRUF_EREIGNISSE) {
    for (const eingaben of [{}, ALLE_SCHALTER]) {
      const namen = laufendeNamen("pruefungen", aufrufKontext(ereignis, eingaben));
      for (const name of HERMES_PRUEFSCHRITTE) assert.ok(!namen.includes(name), `Im Aufruf bei ${ereignis} mit ${JSON.stringify(eingaben)} läuft der hermes-Schritt „${name}“ nicht`);
    }
  }
});

test("Im Aufruf startet pruefungen inputs.lint_befehl und inputs.typ_befehl im Arbeitsordner des aufrufenden Repos und ist grün, wenn beide grün sind", async () => {
  const { lauf, lief } = await pruefungenAusfuehren({ lint_befehl: LINT_BEFEHL, typ_befehl: TYP_BEFEHL });
  assert.equal(lief(LINT_PROTOKOLL), true, `pruefungen startet inputs.lint_befehl im aufrufenden Repo: ${ausgaben(lauf)}`);
  assert.equal(lief(TYP_PROTOKOLL), true, `pruefungen startet inputs.typ_befehl im aufrufenden Repo: ${ausgaben(lauf)}`);
  assert.equal(lauf.rot, false, `pruefungen ist grün, wenn Lint und Typen grün sind: ${ausgaben(lauf)}`);
});

test("Im Aufruf startet pruefungen einen leeren lint_befehl oder typ_befehl nicht", async () => {
  const nurTyp = await pruefungenAusfuehren({ lint_befehl: "", typ_befehl: TYP_BEFEHL });
  assert.equal(nurTyp.lief(TYP_PROTOKOLL), true, `Mit leerem lint_befehl läuft die Typprüfung des Aufrufers: ${ausgaben(nurTyp.lauf)}`);
  assert.equal(nurTyp.lauf.rot, false, `Ein leerer lint_befehl macht pruefungen nicht rot: ${ausgaben(nurTyp.lauf)}`);
  const nurLint = await pruefungenAusfuehren({ lint_befehl: LINT_BEFEHL, typ_befehl: "" });
  assert.equal(nurLint.lief(LINT_PROTOKOLL), true, `Mit leerem typ_befehl läuft der Lint des Aufrufers: ${ausgaben(nurLint.lauf)}`);
  assert.equal(nurLint.lauf.rot, false, `Ein leerer typ_befehl macht pruefungen nicht rot: ${ausgaben(nurLint.lauf)}`);
  for (const eingaben of [{}, { lint_befehl: "", typ_befehl: "" }]) {
    const namen = laufendeNamen("pruefungen", aufrufKontext("pull_request", eingaben));
    const befehle = laufendeSchritte(WORKFLOW.jobs.pruefungen, aufrufKontext("pull_request", eingaben)).filter((schritt) => /LINT_BEFEHL|TYP_BEFEHL/.test(String(schritt.run ?? "")));
    assert.deepEqual(befehle, [], `Ohne lint_befehl und typ_befehl startet kein Schritt einen Befehl des Aufrufers, laufend: ${namen.join(", ")}`);
  }
});

test("Im Aufruf ist pruefungen rot, wenn der Lint oder die Typprüfung des aufrufenden Repos rot ist", async () => {
  const lintRot = await pruefungenAusfuehren({ lint_befehl: ROTER_BEFEHL, typ_befehl: TYP_BEFEHL });
  assert.equal(lintRot.lauf.rot, true, `Ein roter Lint macht pruefungen rot: ${ausgaben(lintRot.lauf)}`);
  assert.equal(lintRot.lief(TYP_PROTOKOLL), true, `Nach rotem Lint läuft die Typprüfung trotzdem, wie in hermes: ${ausgaben(lintRot.lauf)}`);
  const typRot = await pruefungenAusfuehren({ lint_befehl: LINT_BEFEHL, typ_befehl: ROTER_BEFEHL });
  assert.equal(typRot.lauf.rot, true, `Eine rote Typprüfung macht pruefungen rot: ${ausgaben(typRot.lauf)}`);
});

function gitleaksSchritte(kontext) {
  return laufendeSchritte(WORKFLOW.jobs.pruefungen, kontext).filter((schritt) => /pruefen\.mjs"?\s+gitleaks\b/.test(String(schritt.run ?? "")));
}

test("Im Aufruf läuft gitleaks nur mit mit_gitleaks, aus dem zweiten Checkout, mit der Fassung aus GITLEAKS_VERSION in hermes", () => {
  assert.deepEqual(gitleaksSchritte(aufrufKontext("pull_request", { mit_gitleaks: false })), [], "Ohne mit_gitleaks läuft im Aufruf kein gitleaks");
  assert.deepEqual(gitleaksSchritte(aufrufKontext("pull_request")), [], "Mit dem Standard läuft im Aufruf kein gitleaks");
  const { steps: pruefSchritte } = WORKFLOW.jobs.pruefungen;
  const hermesSchritt = pruefSchritte.find((schritt) => schritt.name === "Secret-Scan (gitleaks)");
  for (const ereignis of AUFRUF_EREIGNISSE) {
    const kontext = aufrufKontext(ereignis, { mit_gitleaks: true });
    const schritte = gitleaksSchritte(kontext);
    assert.equal(schritte.length, 1, `Mit mit_gitleaks läuft im Aufruf bei ${ereignis} genau ein gitleaks-Schritt`);
    const [schritt] = schritte;
    assert.match(schritt.run, /\$\{?RUNNER_TEMP\}?\/hermes\/tools\/pruefen\.mjs"?\s+gitleaks\b/, "gitleaks startet pruefen.mjs aus $RUNNER_TEMP/hermes");
    assert.doesNotMatch(schritt.run, WERKZEUG_DES_AUFRUFERS, "gitleaks startet kein Werkzeug des Aufrufers");
    assert.doesNotMatch(schritt.run, /--config/, "gitleaks nimmt die gitleaks.toml des aufrufenden Repos, die pruefen.mjs im Arbeitsordner liest");
    const umgebung = umgebungVon(schritt, kontext);
    const hermesUmgebung = umgebungVon(hermesSchritt, { github: EREIGNISSE[ereignis], inputs: {} });
    assert.equal(umgebung.GITLEAKS_VERSION, hermesUmgebung.GITLEAKS_VERSION, "Der Aufruf nimmt dieselbe gitleaks-Fassung wie hermes");
    assert.equal(umgebung.GITLEAKS_SHA256, hermesUmgebung.GITLEAKS_SHA256, "Der Aufruf prüft dieselbe Prüfsumme wie hermes");
  }
});

function pruefeWerkzeugeAusZweitemCheckout(job, kontext) {
  const schritte = laufendeSchritte(WORKFLOW.jobs[job], kontext);
  const checkout = index(schritte, istHermesCheckout);
  const mv = index(schritte, (schritt) => VERSCHIEBEN.test(String(schritt.run ?? "")));
  assert.ok(checkout >= 0, `Job ${job} checkt im Aufruf sundartha/hermes ein zweites Mal aus`);
  assert.equal(schritte[checkout].with.ref, "${{ inputs.hermes_ref }}", `Job ${job}: der zweite Checkout nimmt den Ref aus inputs.hermes_ref`);
  assert.equal(schritte[checkout].with["persist-credentials"], false, `Job ${job}: der zweite Checkout behält keine Zugangsdaten`);
  assert.equal(schritte[checkout].with.path, ".hermes", `Job ${job}: der zweite Checkout liegt in .hermes`);
  assert.ok(mv > checkout, `Job ${job}: der zweite Checkout wird nach $RUNNER_TEMP/hermes verschoben`);
  schritte.forEach((schritt, stelle) => {
    const lauf = String(schritt.run ?? "");
    const nutzt = String(schritt.uses ?? "");
    assert.doesNotMatch(lauf, WERKZEUG_DES_AUFRUFERS, `Job ${job}, Schritt „${schritt.name}“: kein Werkzeug aus dem Arbeitsordner des Aufrufers`);
    assert.doesNotMatch(lauf, NPM_DES_AUFRUFERS, `Job ${job}, Schritt „${schritt.name}“: kein npm-Skript des Aufrufers`);
    if (nutzt.startsWith("./")) {
      assert.equal(nutzt, AUFRUF_NPM_AKTION, `Job ${job}, Schritt „${schritt.name}“: die einzige lokale Aktion ist node-npm-ci aus dem zweiten Checkout`);
      assert.ok(stelle > checkout && stelle < mv, `Job ${job}: node-npm-ci aus .hermes läuft nach dem zweiten Checkout und vor dem Verschieben`);
    }
    const prueft = /LINT_BEFEHL|TYP_BEFEHL|\bgitleaks\b|\bsemgrep\b/.test(lauf) && !/pip install/.test(lauf);
    if (prueft) assert.ok(stelle > mv, `Job ${job}, Schritt „${schritt.name}“: Lint, Typen, gitleaks und Semgrep laufen erst, wenn der zweite Checkout nicht mehr im Arbeitsordner liegt`);
  });
}

test("Im Aufruf nutzt pruefungen nur Werkzeuge aus dem zweiten Checkout, der vor Lint, Typen und gitleaks aus dem Arbeitsordner verschoben ist", () => {
  for (const ereignis of AUFRUF_EREIGNISSE) {
    for (const eingaben of [{ lint_befehl: LINT_BEFEHL }, ALLE_SCHALTER, { ...ALLE_SCHALTER, mit_npm: false }]) pruefeWerkzeugeAusZweitemCheckout("pruefungen", aufrufKontext(ereignis, eingaben));
  }
});

test("Im Aufruf läuft semgrep mit mit_semgrep pruefen.mjs semgrep aus dem zweiten Checkout im aufrufenden Repo, der hermes-Schritt nicht", () => {
  for (const ereignis of AUFRUF_EREIGNISSE) {
    const kontext = aufrufKontext(ereignis, { mit_semgrep: true });
    const schritte = laufendeSchritte(WORKFLOW.jobs.semgrep, kontext);
    assert.ok(!schritte.some((schritt) => schritt.name === HERMES_SEMGREP_SCHRITT), `Im Aufruf bei ${ereignis} läuft der hermes-Schritt „${HERMES_SEMGREP_SCHRITT}“ nicht`);
    const semgrep = schritte.filter((schritt) => /pruefen\.mjs"?\s+semgrep\b/.test(String(schritt.run ?? "")));
    assert.equal(semgrep.length, 1, `Im Aufruf bei ${ereignis} startet genau ein Schritt pruefen.mjs semgrep`);
    assert.match(semgrep[0].run, /\$\{?RUNNER_TEMP\}?\/hermes\/tools\/pruefen\.mjs"?\s+semgrep\b/, "Semgrep startet pruefen.mjs aus $RUNNER_TEMP/hermes");
    assert.match(semgrep[0].run, /--basis\s+"?\$BASIS"?/, "Semgrep prüft die geänderten Dateien gegen die Basis");
    assert.doesNotMatch(semgrep[0].run, /\bcd\b/, "Semgrep läuft im Arbeitsordner des aufrufenden Repos");
    assert.equal(umgebungVon(semgrep[0], kontext).SEMGREP_OHNE_AUSNAHMEN, "1", "Im Aufruf filtert die Ausnahmeliste von hermes keine Befunde des aufrufenden Repos");
    assert.ok(schritte.some((schritt) => /pip install --quiet semgrep==/.test(String(schritt.run ?? ""))), "Semgrep wird im Aufruf installiert");
    pruefeWerkzeugeAusZweitemCheckout("semgrep", kontext);
  }
});

function npmAktionen(job, kontext) {
  return laufendeSchritte(WORKFLOW.jobs[job], kontext).filter((schritt) => /node-npm-ci$/.test(String(schritt.uses ?? "")));
}

function sparseErlaubt(checkout, pfad) {
  const sparse = checkout.with?.["sparse-checkout"];
  if (sparse === undefined) return true;
  const zeilen = String(sparse).split("\n");
  const eintraege = zeilen.map((zeile) => zeile.trim().replace(/\/$/, "")).filter((zeile) => zeile !== "");
  return eintraege.some((eintrag) => pfad === eintrag || pfad.startsWith(`${eintrag}/`));
}

for (const job of MIT_NPM_JOBS) {
  test(`Im Aufruf läuft in ${job} mit mit_npm npm ci des aufrufenden Repos über node-npm-ci aus dem zweiten Checkout, ohne mit_npm nur setup-node mit Node 22`, () => {
    for (const ereignis of AUFRUF_EREIGNISSE) {
      const mitNpm = aufrufKontext(ereignis, { mit_npm: true });
      const aktionen = npmAktionen(job, mitNpm);
      assert.equal(aktionen.length, 1, `Job ${job} bei ${ereignis}: mit mit_npm läuft genau einmal node-npm-ci`);
      assert.equal(aktionen[0].uses, AUFRUF_NPM_AKTION, `Job ${job}: node-npm-ci kommt aus dem zweiten Checkout`);
      assert.equal(aktionen[0].with?.web, "false", `Job ${job}: node-npm-ci installiert im Aufruf nicht apps/web`);
      const schritte = laufendeSchritte(WORKFLOW.jobs[job], mitNpm);
      const checkout = schritte.find(istHermesCheckout);
      assert.ok(checkout, `Job ${job}: der zweite Checkout läuft vor node-npm-ci`);
      assert.ok(sparseErlaubt(checkout, ".github/actions/node-npm-ci/action.yml"), `Job ${job}: der zweite Checkout enthält .github/actions/node-npm-ci`);
      pruefeWerkzeugeAusZweitemCheckout(job, mitNpm);
      const ohneNpm = aufrufKontext(ereignis, { mit_npm: false });
      assert.deepEqual(npmAktionen(job, ohneNpm), [], `Job ${job} bei ${ereignis}: ohne mit_npm läuft kein npm ci`);
      const setupNode = laufendeSchritte(WORKFLOW.jobs[job], ohneNpm).filter((schritt) => SETUP_NODE.test(String(schritt.uses ?? "")));
      assert.ok(setupNode.length >= 1 && setupNode.every((schritt) => String(schritt.with?.["node-version"]) === "22"), `Job ${job} bei ${ereignis}: ohne mit_npm läuft actions/setup-node mit Node 22`);
    }
  });
}

test("Der zweite Checkout in pruefungen enthält mit mit_gitleaks die ci.yml, aus der pruefen.mjs die erwartete gitleaks-Fassung liest", () => {
  const schritte = laufendeSchritte(WORKFLOW.jobs.pruefungen, aufrufKontext("pull_request", { mit_gitleaks: true }));
  const checkout = schritte.find(istHermesCheckout);
  assert.ok(checkout, "pruefungen checkt im Aufruf hermes ein zweites Mal aus");
  assert.ok(sparseErlaubt(checkout, ".github/workflows/ci.yml"), "Der zweite Checkout enthält .github/workflows/ci.yml");
  assert.ok(sparseErlaubt(checkout, "tools/pruefen.mjs"), "Der zweite Checkout enthält tools/pruefen.mjs");
  assert.match(readFileSync(new URL("../../tools/pruefen.mjs", import.meta.url), "utf8"), /\.github\/workflows\/ci\.yml/, "pruefen.mjs liest die erwartete Fassung aus der ci.yml neben sich");
});
