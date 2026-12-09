import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const WORKFLOW = parse(CI);
const ERKENNUNG_DATEI = "node-erkennung.yml";
const ERKENNUNG = readFileSync(resolve(WURZEL, ".github/workflows", ERKENNUNG_DATEI), "utf8");
const WIDGET_JOB = "widget-browser";
const CHROMIUM_ACTION = "./.github/actions/chromium";
const ACTION_ORDNER = resolve(WURZEL, ".github/actions/chromium");
const FEST = ".github/actions/chromium/fest.json";
const GOOGLE_QUELLE = "https://storage.googleapis.com/chrome-for-testing-public/";
const CHROME_FOR_TESTING_VERSION = /^\d+\.\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const SHA_PIN = /@[0-9a-f]{40}(?:\s|$)/;
const SHA = "s";
const PR_NUMMER = 7;
const TAEGLICH = /^\d{1,2} \d{1,2} \* \* \*$/;

function job(name, workflow = WORKFLOW, datei = "ci.yml") {
  const eintrag = workflow.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ${datei}`);
  return eintrag;
}

function jobText(name, text = CI, datei = "ci.yml") {
  const treffer = text.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z0-9-]+:\\n|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `Job ${name} fehlt in ${datei}`);
  return treffer[1];
}

function alsJavaScript(ausdruck) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function auswerten(ausdruck, github) {
  const funktionen = { always: () => true, success: () => true, failure: () => false, cancelled: () => false, contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };
  return new Function("github", ...Object.keys(funktionen), `return ${alsJavaScript(ausdruck)};`)(github, ...Object.values(funktionen));
}

function laeuft(name, github) {
  const bedingung = job(name).if;
  return bedingung === undefined ? true : Boolean(auswerten(bedingung, github));
}

function gruppe(github) {
  const teile = WORKFLOW.concurrency.group.split(/\$\{\{|\}\}/);
  return teile.map((teil, index) => (index % 2 ? String(auswerten(teil, github) ?? "") : teil)).join("");
}

const EREIGNISSE = {
  pullRequest: (aktion, aenderungen) => ({ event_name: "pull_request", sha: SHA, ref: `refs/pull/${PR_NUMMER}/merge`, event: { action: aktion, changes: aenderungen, pull_request: { number: PR_NUMMER } } }),
  mergeGroup: { event_name: "merge_group", sha: SHA, ref: "refs/heads/gh-readonly-queue/master/pr-7", event: { action: "checks_requested" } },
  push: { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} },
  schedule: { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } },
};

function schritte(name) {
  return job(name).steps ?? [];
}

function schrittIndex(name, passt) {
  return schritte(name).findIndex(passt);
}

function actionText() {
  const pfad = ["action.yml", "action.yaml"].map((datei) => resolve(ACTION_ORDNER, datei)).find((datei) => existsSync(datei));
  assert.ok(pfad, `Die Einrichtung des festen Chromium liegt als Action unter ${CHROMIUM_ACTION}`);
  return readFileSync(pfad, "utf8");
}

function werteIn(wert) {
  if (wert !== null && typeof wert === "object") return Object.values(wert).flatMap(werteIn);
  return [wert];
}

function festeWerte() {
  const pfad = resolve(WURZEL, FEST);
  assert.ok(existsSync(pfad), `Version und Prüfsumme stehen in ${FEST}`);
  const werte = werteIn(JSON.parse(readFileSync(pfad, "utf8"))).filter((wert) => typeof wert === "string");
  return { versionen: werte.filter((wert) => CHROME_FOR_TESTING_VERSION.test(wert)), pruefsummen: werte.filter((wert) => SHA256.test(wert)) };
}

function dateienMit(text) {
  const ausgabe = execFileSync("git", ["grep", "--untracked", "-l", "-F", text], { cwd: WURZEL, encoding: "utf8" }).trim();
  return ausgabe === "" ? [] : ausgabe.split("\n");
}

test("Der Widget-Job richtet das feste Chromium ein, bevor er die Auswahl mit --chrome-pruefen und --ohne-ueberspringen ausführt", () => {
  const einrichtung = schrittIndex(WIDGET_JOB, (schritt) => schritt.uses === CHROMIUM_ACTION);
  const testlauf = schrittIndex(WIDGET_JOB, (schritt) => /\bnpm test\b/.test(schritt.run ?? ""));
  assert.ok(einrichtung >= 0, `Der Widget-Job ruft ${CHROMIUM_ACTION} auf`);
  assert.ok(testlauf > einrichtung, "Der Widget-Job startet npm test erst nach der Einrichtung");
  const lauf = schritte(WIDGET_JOB)[testlauf].run;
  assert.match(lauf, /--ohne-ueberspringen/, "Ein übersprungener Widget-Test macht den Widget-Job rot");
  assert.match(lauf, /--chrome-pruefen/, "Der Schritt, der die Browsertests startet, prüft das Chromium selbst");
  assert.match(jobText(WIDGET_JOB), /node tools\/pruefen\.mjs widget-browser\b/, "Die Dateien kommen aus der Auswahl widget-browser");
});

test("Der Widget-Job vergleicht gegen den Elternteil des Merge-Commits und hat die ganze Historie", () => {
  const checkout = schritte(WIDGET_JOB).find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.ok(checkout, "Der Widget-Job checkt das Repo aus");
  assert.equal(checkout.with?.["fetch-depth"], 0, "fetch-depth: 0, damit die Basis da ist");
  assert.match(jobText(WIDGET_JOB), /git rev-parse HEAD\^1/, "Basis am PR ist HEAD^1 wie in pruefungen");
});

test("Der Widget-Job und die Chromium-Action nutzen keine Geheimnisse, keine Schreibrechte und nur per SHA gepinnte Actions", () => {
  const texte = [jobText(WIDGET_JOB), actionText()];
  for (const text of texte) {
    assert.doesNotMatch(text, /secrets\./, "keine Geheimnisse");
    assert.doesNotMatch(text, /persist-credentials:\s*true/, "keine gespeicherten Zugangsdaten");
    for (const [, ziel] of text.matchAll(/uses:\s*(\S+)/g)) {
      assert.ok(ziel.startsWith("./") || SHA_PIN.test(`${ziel} `), `Action ohne SHA-Pin: ${ziel}`);
    }
  }
  const rechte = job(WIDGET_JOB).permissions;
  if (rechte !== undefined) assert.deepEqual(rechte, { contents: "read" }, "höchstens contents: read");
  const checkout = schritte(WIDGET_JOB).find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.equal(checkout?.with?.["persist-credentials"], false, "persist-credentials: false");
});

test("Chrome for Testing kommt in fester Version aus der Google-Quelle und wird gegen die Prüfsumme geprüft, auch aus dem Zwischenspeicher", () => {
  const { versionen, pruefsummen } = festeWerte();
  assert.equal(versionen.length, 1, `${FEST} nennt genau eine Version, gefunden: ${versionen.join(", ")}`);
  assert.equal(pruefsummen.length, 1, `${FEST} nennt genau eine SHA-256-Prüfsumme, gefunden: ${pruefsummen.join(", ")}`);
  const action = actionText();
  assert.ok(action.includes(GOOGLE_QUELLE), `Die Action lädt aus ${GOOGLE_QUELLE}`);
  assert.match(action, /linux64/, "Die Action lädt die Fassung linux64");
  assert.match(action, /chrome-headless-shell/, "Die Action lädt chrome-headless-shell");
  for (const [adresse] of action.matchAll(/https?:\/\/\S+/g)) {
    assert.ok(adresse.startsWith(GOOGLE_QUELLE), `Nur die offizielle Google-Quelle ist erlaubt, gefunden: ${adresse}`);
  }
  const pruefschritte = (parse(action).runs?.steps ?? []).filter((schritt) => /sha256sum|shasum -a 256/.test(schritt.run ?? ""));
  assert.ok(pruefschritte.length > 0, "Ein Schritt der Action prüft die SHA-256-Prüfsumme");
  for (const schritt of pruefschritte) {
    assert.doesNotMatch(String(schritt.if ?? ""), /cache-hit/, "Die Prüfsumme wird auch nach dem Laden aus dem Zwischenspeicher geprüft");
  }
});

test("Version und Prüfsumme des festen Chromium stehen an genau einer Stelle im Repo", () => {
  const { versionen, pruefsummen } = festeWerte();
  for (const wert of [...versionen, ...pruefsummen]) {
    assert.deepEqual(dateienMit(wert), [FEST], `${wert} steht nur in ${FEST}`);
  }
});

test("CI wartet auf den Widget-Job und lässt ihn nur im Textlauf als übersprungen zu", () => {
  const needs = [job("ci").needs].flat();
  assert.ok(needs.includes(WIDGET_JOB), `${WIDGET_JOB} steht in needs von ci`);
  const sammel = schritte("ci").find((schritt) => schritt.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(sammel, "Schritt „Alle Pflicht-Jobs erfolgreich“ fehlt");
  assert.doesNotMatch(sammel.run, new RegExp(`\\.key != "${WIDGET_JOB}"`), "Ein übersprungener Widget-Job ist außerhalb des Textlaufs rot");
  for (const aktion of ["opened", "synchronize", "reopened"]) {
    assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.pullRequest(aktion)), true, `Widget-Job läuft bei pull_request ${aktion}`);
  }
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.mergeGroup), true, "Widget-Job läuft in der Merge-Queue");
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.pullRequest("edited", { body: { from: "alt" } })), false, "Widget-Job startet bei einer Textänderung nicht");
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.pullRequest("edited", { title: { from: "alt" } })), false, "Widget-Job startet bei einer Titeländerung nicht");
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.push), false, "Ein Push auf master startet keine Widget-Browsertests");
  assert.equal(laeuft("lastlauf", EREIGNISSE.push), false, "Ein Push auf master startet auch keinen Lastlauf mehr, derselbe Commit lief schon in der Merge-Queue");
});

test("Einmal täglich läuft auf master nur der Widget-Job, in einer eigenen Gruppe neben dem Push-Lauf desselben Commits", () => {
  const plan = [WORKFLOW.on.schedule ?? []].flat();
  assert.equal(plan.length, 1, "ci.yml hat genau einen Auslöser schedule");
  assert.match(plan[0].cron, TAEGLICH, `Der Tageslauf läuft einmal täglich, cron: ${plan[0].cron}`);
  assert.deepEqual(WORKFLOW.on.push, { branches: ["master"] }, "push bleibt unverändert");
  assert.deepEqual(WORKFLOW.on.pull_request, { branches: ["master"], types: ["opened", "synchronize", "reopened", "edited"] }, "pull_request bleibt unverändert");
  assert.deepEqual(WORKFLOW.on.merge_group, { types: ["checks_requested"] }, "merge_group bleibt unverändert");
  const imTageslauf = Object.keys(WORKFLOW.jobs).filter((name) => laeuft(name, EREIGNISSE.schedule));
  assert.deepEqual(imTageslauf, [WIDGET_JOB], "Im Tageslauf startet nur der Widget-Job");
  assert.notEqual(gruppe(EREIGNISSE.schedule), gruppe(EREIGNISSE.push), "Tageslauf und Push-Lauf desselben Commits verdrängen sich nicht");
  assert.equal(gruppe(EREIGNISSE.push), `ci-${SHA}`, "Die Gruppe des Push-Laufs bleibt unverändert");
  assert.equal(gruppe(EREIGNISSE.pullRequest("synchronize")), `ci-${PR_NUMMER}`, "Die Gruppe des PR-Laufs bleibt unverändert");
  assert.equal(gruppe(EREIGNISSE.pullRequest("edited")), `ci-${PR_NUMMER}-text`, "Die Gruppe des Textlaufs bleibt unverändert");
});

test("vorprobe-node26 nimmt die Widget-Browserdateien über die Auswahl heraus, behält ihre Aufteilung und richtet kein Chromium ein", () => {
  const lauf = (job("vorprobe-node26", parse(ERKENNUNG), ERKENNUNG_DATEI).steps ?? []).find((schritt) => /\bnpm test\b/.test(schritt.run ?? ""))?.run ?? "";
  assert.ok(lauf.includes("NR % 6 == teil % 6"), "vorprobe-node26 behält die Aufteilung NR % 6 == teil % 6");
  assert.match(lauf, /node tools\/pruefen\.mjs widget-browser\b/, "vorprobe-node26 nimmt die Widget-Browserdateien über die Auswahl heraus");
  assert.ok(!jobText("vorprobe-node26", ERKENNUNG, ERKENNUNG_DATEI).includes(CHROMIUM_ACTION), "vorprobe-node26 richtet kein Chromium ein");
});

test("tests bekommt seine Dateien aus der Liste von verteilung, in der die Widget-Browserdateien fehlen, und richtet kein Chromium ein", () => {
  const lauf = schritte("tests").find((schritt) => /\bnpm test\b/.test(schritt.run ?? ""))?.run ?? "";
  assert.ok([job("tests").needs].flat().includes("verteilung"), "tests nimmt die Teile von verteilung");
  assert.match(jobText("verteilung"), /node tools\/testverteilung\.mjs\b/, "verteilung bildet die Liste mit tools/testverteilung.mjs, ohne die Widget-Browserdateien");
  assert.doesNotMatch(lauf, /NR % 12/, "tests kennt die Aufteilung NR % 12 nicht mehr");
  assert.doesNotMatch(lauf, /widget-browser/, "tests wählt die Dateien nicht mehr selbst aus, die Widget-Browserdateien fehlen schon in der Liste");
  assert.ok(!jobText("tests").includes(CHROMIUM_ACTION), "tests richtet kein Chromium ein");
});

test("wiederholung und mutation richten das feste Chromium nur bedingt ein", () => {
  for (const name of ["wiederholung", "mutation"]) {
    const einrichtung = schritte(name).find((schritt) => schritt.uses === CHROMIUM_ACTION);
    assert.ok(einrichtung, `${name} kann vor Widget-Browserdateien das feste Chromium einrichten`);
    assert.ok(einrichtung.if !== undefined, `${name} richtet das Chromium nur bei einem widget-relevanten PR ein`);
    assert.match(String(einrichtung.if), /steps\.widget\.outputs\.betroffen == 'true'/, `${name} richtet das Chromium nur ein, wenn widget-browser die Änderung als betroffen meldet`);
  }
  assert.match(jobText("wiederholung"), /node tools\/pruefen\.mjs widget-browser\b/, "Die Wiederholung fragt widget-browser, ob die Änderung betroffen ist");
});
