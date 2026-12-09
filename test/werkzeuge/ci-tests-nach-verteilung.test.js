import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const WORKFLOW = parse(CI);
const VERTEILUNG_FRIST_MINUTEN = 5;
const TESTS_FRIST_MINUTEN = 20;
const AUFBEWAHRUNG_TAGE = 14;
const ARTEFAKT = "testlauf-${{ matrix.teil }}";
const DAUER_DATEI = "dauer-${{ matrix.teil }}.json";
const UPLOAD = "actions/upload-artifact@";
const SHA = "s";
const PR_NUMMER = 7;

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function jobText(name) {
  const treffer = CI.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z0-9-]+:\\n|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `Job ${name} fehlt in ci.yml`);
  return treffer[1];
}

function alsJavaScript(ausdruck) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function laeuft(name, github) {
  const bedingung = job(name).if;
  if (bedingung === undefined) return true;
  const funktionen = { always: () => true, success: () => true, failure: () => false, cancelled: () => false, contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };
  return Boolean(new Function("github", ...Object.keys(funktionen), `return ${alsJavaScript(bedingung)};`)(github, ...Object.values(funktionen)));
}

const EREIGNISSE = [
  ["pull_request opened", { event_name: "pull_request", sha: SHA, event: { action: "opened", pull_request: { number: PR_NUMMER } } }],
  ["pull_request synchronize", { event_name: "pull_request", sha: SHA, event: { action: "synchronize", pull_request: { number: PR_NUMMER } } }],
  ["pull_request reopened", { event_name: "pull_request", sha: SHA, event: { action: "reopened", pull_request: { number: PR_NUMMER } } }],
  ["pull_request edited", { event_name: "pull_request", sha: SHA, event: { action: "edited", changes: { body: { from: "alt" } }, pull_request: { number: PR_NUMMER } } }],
  ["merge_group", { event_name: "merge_group", sha: SHA, event: { action: "checks_requested" } }],
  ["push auf master", { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} }],
  ["schedule", { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } }],
];

function schritte(name) {
  return job(name).steps ?? [];
}

function testlaufIndex() {
  return schritte("tests").findIndex((schritt) => /\bnpm test\b/.test(schritt.run ?? ""));
}

test("Der Job verteilung läuft bei denselben Ereignissen wie tests, mit Frist 5 Minuten, und gibt die Teile an tests weiter", () => {
  for (const [name, github] of EREIGNISSE) {
    assert.equal(laeuft("verteilung", github), laeuft("tests", github), `verteilung und tests laufen bei ${name} gleich`);
  }
  assert.equal(job("verteilung")["timeout-minutes"], VERTEILUNG_FRIST_MINUTEN, `verteilung hat die Frist ${VERTEILUNG_FRIST_MINUTEN} Minuten`);
  assert.equal(job("tests")["timeout-minutes"], TESTS_FRIST_MINUTEN, `tests behält die Frist ${TESTS_FRIST_MINUTEN} Minuten`);
  assert.ok([job("tests").needs].flat().includes("verteilung"), "tests braucht verteilung");
  assert.match(jobText("verteilung"), /node tools\/testverteilung\.mjs\b/, "verteilung rechnet die Teile mit tools/testverteilung.mjs");
  assert.ok(Object.keys(job("verteilung").outputs ?? {}).length > 0, "verteilung gibt die Teile als Ausgabe weiter");
});

test("verteilung holt die Dauern aus dem letzten erfolgreichen Lauf der Merge-Schlange, und ein gescheiterter Abruf macht den Job nicht rot", () => {
  const text = jobText("verteilung");
  assert.match(text, /merge_group/, "Die Dauern kommen aus einem Lauf der Merge-Schlange");
  assert.match(text, /success/, "Die Dauern kommen aus einem erfolgreichen Lauf");
  assert.match(text, /testlauf-/, "Die Dauern kommen aus den Artefakten testlauf-<teil>");
  assert.doesNotMatch(text, /secrets\./, "verteilung nutzt keine Geheimnisse");
  const abruf = schritte("verteilung").filter((schritt) => /\bgh\b|download-artifact/.test(`${schritt.run ?? ""} ${schritt.uses ?? ""}`));
  assert.ok(abruf.length > 0, "Ein Schritt ruft die Dauern ab");
  for (const schritt of abruf) {
    const faengtAb = schritt["continue-on-error"] === true || /\|\|/.test(schritt.run ?? "");
    assert.ok(faengtAb, `Scheitert der Abruf (${schritt.name ?? schritt.uses}), läuft die Verteilung mit einer Warnung weiter`);
  }
});

test("tests heißt Tests <teil>/<anzahl>, nimmt so viele Teile, wie verteilung meldet, und kennt NR % 12 nicht mehr", () => {
  const tests = job("tests");
  assert.match(tests.name, /^Tests \$\{\{ *matrix\.teil *\}\}\/\$\{\{[^}]*needs\.verteilung\.outputs\.[^}]*\}\}$/, `Name ist Tests <teil>/<anzahl aus verteilung>, erhalten ${tests.name}`);
  assert.match(String(tests.strategy?.matrix?.teil ?? tests.strategy?.matrix ?? ""), /fromJSON\(needs\.verteilung\.outputs\./, "Die Teile der Matrix kommen aus der Ausgabe von verteilung");
  assert.equal(tests.strategy?.["fail-fast"], false, "Ein roter Teil bricht die anderen nicht ab");
  assert.doesNotMatch(jobText("tests"), /NR %/, "Die Aufteilung nach Reihenfolge gibt es nicht mehr");
});

test("Teil k startet seine Dateien in genau einem Aufruf npm test -- <dateien> -- --test-concurrency=4", () => {
  const aufrufe = schritte("tests").filter((schritt) => /\bnpm test\b/.test(schritt.run ?? ""));
  assert.equal(aufrufe.length, 1, "Genau ein Schritt startet npm test");
  const lauf = aufrufe[0].run;
  assert.equal([...lauf.matchAll(/\bnpm test\b/g)].length, 1, "Der Schritt ruft npm test genau einmal auf");
  assert.match(lauf, /\bnpm test -- .+ -- --test-concurrency=4/, "npm test bekommt die Dateien des Teils und --test-concurrency=4");
  assert.match(`${lauf} ${JSON.stringify(aufrufe[0].env ?? {})}`, /matrix\.teil|\$TEIL/, "Der Schritt nimmt die Dateien des eigenen Teils");
  assert.match(`${lauf} ${JSON.stringify(aufrufe[0].env ?? {})}`, /needs\.verteilung\.outputs\.|testverteilung/, "Die Dateien kommen aus der Verteilung");
});

test("Nach dem Testlauf, auch wenn er rot ist, entsteht dauer-<teil>.json", () => {
  const testlauf = testlaufIndex();
  assert.ok(testlauf >= 0, "tests startet npm test");
  const lauf = schritte("tests")[testlauf];
  const mitDauern = `${lauf.run} ${JSON.stringify(lauf.env ?? {})}`;
  assert.match(mitDauern, /TESTDAUER_DATEI/, "Der Testlauf schreibt die Dauern über TESTDAUER_DATEI");
  assert.ok(mitDauern.includes("dauer-"), "Die Dauern landen in dauer-<teil>.json");
});

const NUR_NACH_FEHLSCHLAG = /^always\(\) && steps\.([\w-]+)\.outcome == 'failure'$/;

function uploads() {
  return schritte("tests").filter((schritt) => String(schritt.uses ?? "").startsWith(UPLOAD) && String(schritt.with?.name ?? "") === ARTEFAKT);
}

function bedingungVon(schritt) {
  const ohneKlammer = String(schritt.if ?? "").trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.trim().replace(/\s+/g, " ");
}

function hochladen(gelingt) {
  const ausgaenge = {};
  const versuche = [];
  let jobRot = true;
  for (const schritt of uploads()) {
    const bedingung = bedingungVon(schritt);
    const treffer = NUR_NACH_FEHLSCHLAG.exec(bedingung);
    const startet = treffer ? ausgaenge[treffer[1]] === "failure" : bedingung === "always()";
    if (!startet) continue;
    const ausgang = gelingt[versuche.length] ? "success" : "failure";
    versuche.push(schritt);
    if (schritt.id !== undefined) ausgaenge[schritt.id] = ausgang;
    jobRot = ausgang === "failure" && schritt["continue-on-error"] !== true;
    if (jobRot) break;
  }
  return { versuche, jobRot };
}

test("Jeder Teil lädt nach dem Testlauf, auch bei Rot, das Artefakt testlauf-<teil> mit dauer-<teil>.json hoch, 14 Tage aufbewahrt", () => {
  const [erster] = uploads();
  assert.ok(erster, `tests lädt das Artefakt ${ARTEFAKT} hoch`);
  assert.equal(bedingungVon(erster), "always()", "Das Hochladen läuft auch, wenn der Testlauf rot ist");
  assert.ok(schritte("tests").indexOf(erster) > testlaufIndex(), "Das Hochladen folgt auf den Testlauf");
  assert.ok(String(erster.with.path).includes(DAUER_DATEI), `Das Artefakt enthält ${DAUER_DATEI}`);
  assert.equal(erster.with["retention-days"], AUFBEWAHRUNG_TAGE, `Aufbewahrung ${AUFBEWAHRUNG_TAGE} Tage`);
});

test("Scheitert das Hochladen, folgt genau ein zweiter Versuch mit demselben Namen und Pfad und overwrite", () => {
  const { versuche, jobRot } = hochladen([false, true]);
  assert.equal(versuche.length, 2, "Nach einem gescheiterten Hochladen folgt genau ein zweiter Versuch");
  assert.equal(jobRot, false, "Gelingt der zweite Versuch, ist der Job wegen des Hochladens nicht rot");
  const [erster, zweiter] = versuche;
  assert.equal(zweiter.uses, erster.uses, "Der zweite Versuch nutzt dieselbe Aktion");
  assert.deepEqual(zweiter.with, { ...erster.with, overwrite: true }, "Der zweite Versuch nutzt denselben Namen und Pfad mit overwrite: true");
});

test("Scheitern beide Versuche, ist der Job rot und es gibt keinen dritten", () => {
  const { versuche, jobRot } = hochladen([false, false, false]);
  assert.equal(versuche.length, 2, "Es gibt genau zwei Versuche");
  assert.equal(jobRot, true, "Scheitert auch der zweite Versuch, ist der Job rot");
  assert.equal(job("tests")["continue-on-error"], undefined, "Der Job tests fängt den Fehler nicht ab");
});

test("Gelingt das erste Hochladen, läuft kein zweites", () => {
  const { versuche, jobRot } = hochladen([true]);
  assert.equal(versuche.length, 1, "Nur ein Versuch, wenn er gelingt");
  assert.equal(jobRot, false, "Der Job ist wegen des Hochladens nicht rot");
});
