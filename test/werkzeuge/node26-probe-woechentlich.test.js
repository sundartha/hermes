import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WERKZEUG = join(REPO_ROOT, "tools/mutation-laeufe.mjs");
const ERKENNUNG_DATEI = ".github/workflows/node-erkennung.yml";
const CI_DATEI = ".github/workflows/ci.yml";
const GIT_ICH = ["-c", "user.name=Probe", "-c", "user.email=probe@example.invalid"];
const PROBE_JOB = "vorprobe-node26";
const MELDE_JOB = "vorprobe-melden";
const PROBE_LABEL = "node26-vorprobe";
const LAUF_URL = "https://github.com/sundartha/hermes/actions/runs/424242";
const OFFENES_PROBE_ISSUE = 7301;
const NICHT_IN_CI = /läuft noch nicht in der CI/;
const LISTE_MIT_NODE_26 = [{ version: "v26.13.0", date: "2026-10-28", lts: "Lithium" }];
const HEUTE_NODE_26_FAELLIG = "2026-11-11";
const AUSFUEHRBAR = 0o755;

const workflow = () => parse(readFileSync(join(REPO_ROOT, ERKENNUNG_DATEI), "utf8"));

function falscherGh() {
  return [
    `#!${process.execPath}`,
    'const { appendFileSync, readFileSync } = require("node:fs");',
    "const argumente = process.argv.slice(2);",
    'const wert = (...namen) => { const i = argumente.findIndex((a) => namen.includes(a)); return i < 0 ? undefined : argumente[i + 1]; };',
    'const datei = wert("--body-file", "-F");',
    'const text = datei === undefined ? wert("--body", "-b") : readFileSync(datei === "-" ? 0 : datei, "utf8");',
    'appendFileSync(process.env.PROBE_LOG, JSON.stringify({ argumente, text }) + "\\n");',
    'const zeile = argumente.join(" ");',
    'if (zeile.includes("updates-pausiert")) process.stdout.write("[]");',
    'else if (zeile.startsWith("pr list")) process.stdout.write("[]");',
    'else if (zeile.startsWith("issue list") || (argumente[0] === "api" && zeile.includes("issues"))) process.stdout.write(process.env.PROBE_OFFEN ?? "[]");',
  ].join("\n");
}

function schreibe(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function werkzeugOrdner(t) {
  const ordner = mkdtempSync(join(tmpdir(), "node26-probe-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  schreibe(ordner, "bin/gh", falscherGh());
  schreibe(ordner, "bin/npm", `#!/bin/sh\necho '{"argumente":["npm"]}' >> "$PROBE_LOG"\n`);
  chmodSync(join(ordner, "bin/gh"), AUSFUEHRBAR);
  chmodSync(join(ordner, "bin/npm"), AUSFUEHRBAR);
  writeFileSync(join(ordner, "log.txt"), "");
  return ordner;
}

function starte(ordner, { cwd, argumente, zusatzEnv = {} }) {
  const ergebnis = spawnSync(process.execPath, [WERKZEUG, ...argumente], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(ordner, "bin")}:${process.env.PATH}`, PROBE_LOG: join(ordner, "log.txt"), ...zusatzEnv },
  });
  const aufrufe = readFileSync(join(ordner, "log.txt"), "utf8").split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile));
  return { ergebnis, aufrufe };
}

function melden(t, offeneIssues) {
  const ordner = werkzeugOrdner(t);
  return starte(ordner, { cwd: ordner, argumente: ["node-vorprobe-melden", "--lauf", LAUF_URL], zusatzEnv: { PROBE_OFFEN: JSON.stringify(offeneIssues) } });
}

function ghAufrufe(aufrufe, ...befehl) {
  return aufrufe.filter(({ argumente }) => befehl.every((teil, i) => argumente[i] === teil));
}

function erkennung(t, dateien) {
  const ordner = werkzeugOrdner(t);
  const wurzel = join(ordner, "repo");
  for (const [pfad, inhalt] of Object.entries(dateien)) schreibe(wurzel, pfad, inhalt);
  execFileSync("git", ["init", "--bare", "-q", "-b", "master", join(ordner, "entfernt.git")]);
  const git = (...argumente) => execFileSync("git", [...GIT_ICH, ...argumente], { cwd: wurzel, encoding: "utf8" });
  git("init", "-q", "-b", "master");
  git("add", "-A");
  git("commit", "-q", "-m", "Start");
  git("remote", "add", "origin", join(ordner, "entfernt.git"));
  git("push", "-q", "origin", "master");
  writeFileSync(join(ordner, "liste.json"), JSON.stringify(LISTE_MIT_NODE_26));
  const lauf = starte(ordner, { cwd: wurzel, argumente: ["node-erkennung", "--liste", join(ordner, "liste.json"), "--heute", HEUTE_NODE_26_FAELLIG] });
  return { ...lauf, prGeoeffnet: ghAufrufe(lauf.aufrufe, "pr", "create").length > 0 };
}

function kleinesRepo(zusatz) {
  return {
    ".nvmrc": "22.18\n",
    "package.json": `{\n  "engines": {\n    "node": ">=22.18 <27"\n  },\n  "devDependencies": {\n    "@types/node": "22.20.5"\n  }\n}\n`,
    "package-lock.json": "{}\n",
    "render.yaml": "services:\n  - type: web\n    runtime: node\n",
    ".github/actions/node-npm-ci/action.yml": 'inputs:\n  node-version:\n    default: "22"\n',
    [CI_DATEI]: "jobs:\n  a:\n    steps:\n      - with:\n          node-version: 22\n",
    ...zusatz,
  };
}

const ERKENNUNG_MIT_NODE_26 = 'jobs:\n  vorprobe-node26:\n    steps:\n      - with:\n          node-version: "26"\n';
const ERKENNUNG_OHNE_NODE_26 = "jobs:\n  erkennen:\n    steps:\n      - with:\n          node-version: 22\n";

const AUSDRUCK_KLAMMER_AUF = "${{";
const AUSDRUCK_KLAMMER_ZU = "}}";

function ohneAusdrucksKlammern(bedingung) {
  const text = String(bedingung).trim();
  if (!text.startsWith(AUSDRUCK_KLAMMER_AUF) || !text.endsWith(AUSDRUCK_KLAMMER_ZU)) return text;
  return text.slice(AUSDRUCK_KLAMMER_AUF.length, -AUSDRUCK_KLAMMER_ZU.length).trim();
}

function bedingungErfuellt(bedingung, { ereignis, probe }) {
  const ausdruck = ohneAusdrucksKlammern(bedingung);
  const hatStatus = ["always()", "failure()", "cancelled()", "success()"].some((status) => ausdruck.includes(status));
  const ersetzungen = [
    [`needs.${PROBE_JOB}.result`, JSON.stringify(probe)],
    ["github.event_name", JSON.stringify(ereignis)],
    ["always()", "true"],
    ["cancelled()", "false"],
    ["failure()", JSON.stringify(probe === "failure")],
    ["success()", JSON.stringify(probe === "success")],
    ["'", '"'],
  ];
  let js = hatStatus ? ausdruck : `success() && (${ausdruck})`;
  for (const [alt, neu] of ersetzungen) js = js.replaceAll(alt, neu);
  return Function(`"use strict"; return (${js});`)();
}

test("Der Wochenlauf enthält die Node-26-Probe in sechs Teilen über die ganze Testsuite", () => {
  const job = workflow().jobs[PROBE_JOB];
  assert.ok(job, `node-erkennung.yml soll den Job ${PROBE_JOB} enthalten`);
  assert.equal(job.name, "Vorprobe Node 26 ${{ matrix.teil }}/6");
  assert.deepEqual(job.strategy?.matrix?.teil, [1, 2, 3, 4, 5, 6]);
  assert.ok(job.steps.some((schritt) => schritt.with?.["node-version"] === "26"), "ein Schritt soll Node \"26\" einrichten");
  const laeufe = job.steps.map((schritt) => schritt.run ?? "").join("\n");
  assert.match(laeufe, /NR % 6 == teil % 6/);
  assert.match(laeufe, /npm test -- /);
  assert.match(laeufe, /node tools\/pruefen\.mjs widget-browser --alle/, "die Probe nimmt die Widget-Browserdateien heraus");
  assert.doesNotMatch(JSON.stringify(job), /\.\/\.github\/actions\/chromium/, "die Probe richtet kein Chromium ein");
});

test("Die Node-26-Probe läuft wöchentlich und von Hand, nie beim Paket-Nachstart über workflow_run", () => {
  const { on: ausloeser, jobs } = workflow();
  assert.ok(jobs[PROBE_JOB], `Job ${PROBE_JOB} fehlt`);
  assert.ok("schedule" in ausloeser && "workflow_dispatch" in ausloeser);
  assert.equal(jobs[PROBE_JOB].if, "github.event_name != 'workflow_run'");
});

test("Die Node-26-Probe darf nur lesen und erreicht kein Geheimnis", () => {
  const job = workflow().jobs[PROBE_JOB];
  assert.ok(job, `Job ${PROBE_JOB} fehlt`);
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.doesNotMatch(JSON.stringify(job), /secrets\./);
  assert.equal("timeout-minutes" in job, false);
  assert.equal("continue-on-error" in job, false, "sonst sieht das Melden eine rote Probe als grün");
});

const MELDE_FAELLE = [
  { ereignis: "schedule", probe: "failure", meldet: true },
  { ereignis: "schedule", probe: "cancelled", meldet: true },
  { ereignis: "workflow_dispatch", probe: "failure", meldet: true },
  { ereignis: "schedule", probe: "success", meldet: false },
  { ereignis: "workflow_dispatch", probe: "success", meldet: false },
  { ereignis: "workflow_run", probe: "skipped", meldet: false },
];

for (const { ereignis, probe, meldet } of MELDE_FAELLE) {
  test(`Bei ${ereignis} und Probe ${probe} läuft das Melden${meldet ? "" : " nicht"}`, () => {
    const job = workflow().jobs[MELDE_JOB];
    assert.ok(job, `node-erkennung.yml soll den Job ${MELDE_JOB} enthalten`);
    assert.ok([job.needs].flat().includes(PROBE_JOB), `${MELDE_JOB} soll auf ${PROBE_JOB} warten`);
    assert.equal(bedingungErfuellt(job.if ?? "true", { ereignis, probe }), meldet);
  });
}

test("Das Melden ruft den Melde-Befehl mit der Lauf-URL auf", () => {
  const job = workflow().jobs[MELDE_JOB];
  assert.ok(job, `Job ${MELDE_JOB} fehlt`);
  const laeufe = job.steps.map((schritt) => schritt.run ?? "");
  assert.ok(laeufe.some((lauf) => /^node tools\/mutation-laeufe\.mjs node-vorprobe-melden --lauf \S+/.test(lauf.trim())), laeufe.join("\n"));
});

test("Rote Probe ohne offenes Probe-Issue: genau ein neues Issue mit Lauf-Link und Labels, kein Kommentar", (t) => {
  const { ergebnis, aufrufe } = melden(t, []);
  assert.equal(ergebnis.status, 0, ergebnis.stderr);
  const angelegt = ghAufrufe(aufrufe, "issue", "create");
  assert.equal(angelegt.length, 1, "genau ein gh issue create erwartet");
  const [{ argumente, text }] = angelegt;
  const labels = argumente.filter((_, i) => argumente[i - 1] === "--label" || argumente[i - 1] === "-l").join(",").split(",");
  assert.ok(labels.includes(PROBE_LABEL), `Label ${PROBE_LABEL} fehlt: ${argumente.join(" ")}`);
  assert.ok(labels.includes("bereich:tests"), `Label bereich:tests fehlt: ${argumente.join(" ")}`);
  assert.ok(text?.startsWith("Kurz: "), `Text soll mit „Kurz: “ beginnen: ${text}`);
  assert.ok(text.includes(LAUF_URL), "Text soll die Lauf-URL nennen");
  assert.equal(ghAufrufe(aufrufe, "issue", "comment").length, 0);
});

test("Rote Probe mit offenem Probe-Issue: genau ein Kommentar mit Lauf-Link an dieses Issue, kein zweites Issue", (t) => {
  const { ergebnis, aufrufe } = melden(t, [{ number: OFFENES_PROBE_ISSUE }]);
  assert.equal(ergebnis.status, 0, ergebnis.stderr);
  const kommentare = ghAufrufe(aufrufe, "issue", "comment");
  assert.equal(kommentare.length, 1, "genau ein gh issue comment erwartet");
  assert.equal(kommentare[0].argumente[2], String(OFFENES_PROBE_ISSUE));
  assert.ok(kommentare[0].text?.includes(LAUF_URL), "Kommentar soll die Lauf-URL nennen");
  assert.equal(ghAufrufe(aufrufe, "issue", "create").length, 0, "kein zweites Issue");
});

test("Läuft Node 26 nur im Wochenlauf, findet die Node-Erkennung die Zielversion und öffnet den PR", (t) => {
  const { ergebnis, prGeoeffnet } = erkennung(t, kleinesRepo({ [ERKENNUNG_DATEI]: ERKENNUNG_MIT_NODE_26 }));
  assert.doesNotMatch(ergebnis.stderr, NICHT_IN_CI);
  assert.equal(ergebnis.status, 0, ergebnis.stderr);
  assert.equal(prGeoeffnet, true);
});

test("Mit den echten Workflows des Repos bricht die Node-Erkennung bei fälligem Node 26 nicht ab", (t) => {
  const dateien = {};
  for (const pfad of ["package.json", "render.yaml"]) dateien[pfad] = readFileSync(join(REPO_ROOT, pfad), "utf8");
  const echteGithub = execFileSync("git", ["ls-files", ".github"], { cwd: REPO_ROOT, encoding: "utf8" }).trim().split("\n");
  for (const pfad of echteGithub) dateien[pfad] = readFileSync(join(REPO_ROOT, pfad), "utf8");
  dateien[".nvmrc"] = "22.18\n";
  dateien["package-lock.json"] = "{}\n";
  const { ergebnis, prGeoeffnet } = erkennung(t, dateien);
  assert.doesNotMatch(ergebnis.stderr, NICHT_IN_CI);
  assert.equal(ergebnis.status, 0, ergebnis.stderr);
  assert.equal(prGeoeffnet, true);
});

test("Nennt keiner der beiden Workflows Node 26, bricht die Node-Erkennung ab und öffnet keinen PR", (t) => {
  const { ergebnis, prGeoeffnet } = erkennung(t, kleinesRepo({ [ERKENNUNG_DATEI]: ERKENNUNG_OHNE_NODE_26 }));
  assert.notEqual(ergebnis.status, 0);
  assert.match(ergebnis.stderr, NICHT_IN_CI);
  assert.equal(prGeoeffnet, false);
});

test("Fehlt node-erkennung.yml und nennt die CI Node 26 nicht, kommt dieselbe Meldung statt eines Absturzes", (t) => {
  const { ergebnis, prGeoeffnet } = erkennung(t, kleinesRepo({}));
  assert.notEqual(ergebnis.status, 0);
  assert.match(ergebnis.stderr, NICHT_IN_CI);
  assert.equal(prGeoeffnet, false);
});

test("Fehlt node-erkennung.yml und nennt die CI Node 26, läuft die Node-Erkennung wie bisher weiter", (t) => {
  const ciMitNode26 = "jobs:\n  a:\n    steps:\n      - with:\n          node-version: 22\n      - with:\n          node-version: 26\n";
  const { ergebnis, prGeoeffnet } = erkennung(t, kleinesRepo({ [CI_DATEI]: ciMitNode26 }));
  assert.equal(ergebnis.status, 0, ergebnis.stderr);
  assert.equal(prGeoeffnet, true);
});
