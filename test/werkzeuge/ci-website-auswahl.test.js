import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { arbeitsplatz, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import {
  AUFRUF_EINGABEN,
  EREIGNISSE,
  GRUEN,
  ROT,
  laeuft,
  runnerUmgebung,
  textMitAusdruecken,
  workflow,
} from "../helpers/workflow-ausdruck.js";

const WERKZEUGE = resolve(import.meta.dirname, "../../tools");
const WORKFLOW = workflow("ci.yml");
const HERMES = {};
const AUSWAHL = "website-auswahl";
const WERKZEUG = "tools/website-auswahl.mjs";
const EREIGNISSE_MIT_AUSWAHL = ["pull_request", "merge_group"];

const DATEIEN_DER_WEBSITE = {
  ".github/actions/chromium/action.yml": "name: Chromium\n",
  "apps/web/src/pages/index.astro": '---\nimport { karte } from "../../../../src/ui/karte.ts";\n---\n',
  "apps/web/test/seite.test.js": 'new URL("../../../render.yaml", import.meta.url);\nconst KOPIERT = "src/ui";\n',
  "package-lock.json": "{}\n",
  "package.json": "{}\n",
  "render.yaml": "services: []\n",
  "src/begriffe/farbe.ts": 'export const farbe = "blau";\n',
  "src/ui/karte.ts": 'export { farbe as karte } from "../begriffe/farbe.ts";\n',
  "src/ui/weitere.ts": "export {};\n",
  "test/testbaenke-run.mjs": "export {};\n",
};
const ANDERE_DATEIEN = {
  "README.md": "Probe\n",
  "docs/render.yaml": "services: []\n",
  "src/billing/kosten.ts": "export const kosten = 1;\n",
  "test/billing/kosten.test.js": 'import "../../src/billing/kosten.ts";\n',
};
const WEBSITE_GEAENDERT = { "src/begriffe/farbe.ts": 'export const farbe = "rot";\n' };
const ANDERES_GEAENDERT = { "src/billing/kosten.ts": "export const kosten = 2;\n" };

function job(name) {
  assert.ok(WORKFLOW.jobs[name], `Der Job ${name} fehlt in ci.yml`);
  return WORKFLOW.jobs[name];
}

function git(ordner, argumente, input) {
  const befehl = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente];
  return execFileSync("git", befehl, { cwd: ordner, env: runnerUmgebung(), encoding: "utf8", input }).trim();
}

function speichern(ordner, dateien) {
  schreibeDateien(ordner, dateien);
  git(ordner, ["add", "-A"]);
  git(ordner, ["commit", "-q", "-m", "Stand"]);
  return git(ordner, ["rev-parse", "HEAD"]);
}

function probe(t, aenderung) {
  const platz = arbeitsplatz("ci-website-auswahl");
  t.after(platz.aufraeumen);
  git(platz.arbeit, ["init", "-q"]);
  cpSync(WERKZEUGE, join(platz.arbeit, "tools"), { recursive: true });
  const basis = speichern(platz.arbeit, { ...DATEIEN_DER_WEBSITE, ...ANDERE_DATEIEN });
  speichern(platz.arbeit, aenderung);
  return { platz, basis };
}

function ereignisMitBasis(name, basis) {
  const { event, ...rest } = EREIGNISSE[name];
  if (name !== "merge_group") return { ...rest, event };
  return { ...rest, event: { ...event, merge_group: { ...event.merge_group, base_sha: basis } } };
}

function ergebnisseFuer(name, ergebnisse) {
  return Object.fromEntries([job(name).needs].flat().map((vorher) => [vorher, ergebnisse[vorher] ?? { result: "success", outputs: {} }]));
}

async function ciNach(t, ereignis, aenderung) {
  job(AUSWAHL);
  const { platz, basis } = probe(t, aenderung);
  const kontext = { github: ereignisMitBasis(ereignis, basis), inputs: HERMES };
  assert.ok(laeuft(job(AUSWAHL).if, kontext), `Die Auswahl läuft bei ${ereignis}`);
  const auswahl = await jobAusfuehren(WORKFLOW, AUSWAHL, { kontext, platz });
  const ergebnisse = { [AUSWAHL]: { result: auswahl.rot ? "failure" : "success", outputs: auswahl.ausgaben } };
  const vorWebtests = { ...kontext, needs: ergebnisseFuer("webtests", ergebnisse) };
  const webtestsLaufen = laeuft(job("webtests").if, vorWebtests, auswahl.rot ? ROT : GRUEN);
  ergebnisse.webtests = { result: webtestsLaufen ? "success" : "skipped", outputs: {} };
  const vorCi = { ...kontext, needs: ergebnisseFuer("ci", ergebnisse) };
  const ci = await jobAusfuehren(WORKFLOW, "ci", { kontext: vorCi, platz });
  const protokoll = [...auswahl.gelaufen, ...ci.gelaufen]
    .map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`)
    .join("\n");
  return { webtestsLaufen, ciRot: ci.rot, protokoll, kontext: vorWebtests, arbeit: platz.arbeit };
}

function dateienNachCheckout(kontext, arbeit) {
  const { with: eingaben } = job("webtests").steps.find(({ uses }) => /^actions\/checkout@/.test(uses ?? ""));
  const muster = textMitAusdruecken(eingaben["sparse-checkout"] ?? "", kontext);
  if (muster !== "") {
    const art = eingaben["sparse-checkout-cone-mode"] === false ? "--no-cone" : "--cone";
    git(arbeit, ["sparse-checkout", "set", art, "--stdin"], muster);
  }
  const dateien = git(arbeit, ["ls-files"]).split("\n");
  return dateien.filter((datei) => existsSync(join(arbeit, datei)) && !datei.startsWith("tools/"));
}

for (const ereignis of EREIGNISSE_MIT_AUSWAHL) {
  test(`Erreicht die Änderung die Website nicht, startet bei ${ereignis} kein Website-Test, und CI ist grün`, async (t) => {
    const { webtestsLaufen, ciRot, protokoll } = await ciNach(t, ereignis, ANDERES_GEAENDERT);
    assert.equal(webtestsLaufen, false, `Die Website-Tests werden übersprungen:\n${protokoll}`);
    assert.equal(ciRot, false, `CI ist grün:\n${protokoll}`);
  });

  test(`Erreicht die Änderung die Website, starten bei ${ereignis} die Website-Tests`, async (t) => {
    const { webtestsLaufen, ciRot, protokoll } = await ciNach(t, ereignis, WEBSITE_GEAENDERT);
    assert.equal(webtestsLaufen, true, `Die Website-Tests laufen:\n${protokoll}`);
    assert.equal(ciRot, false, `Sind sie grün, ist CI grün:\n${protokoll}`);
  });
}

test("Die Website-Tests laufen nur mit den Dateien, die die Auswahl kennt: Übersieht sie eine, fehlt sie dem Test, und er wird rot", async (t) => {
  const { kontext, arbeit } = await ciNach(t, "pull_request", WEBSITE_GEAENDERT);
  assert.deepEqual(dateienNachCheckout(kontext, arbeit), Object.keys(DATEIEN_DER_WEBSITE).sort());
});

for (const [fall, inhalt] of [
  ["scheitert", "process.exitCode = 1;\n"],
  ["nennt ein Ergebnis und scheitert dann", 'console.log(\'{"betroffen":false,"dateien":[]}\');\nprocess.exitCode = 1;\n'],
  ["nennt kein Ergebnis", "export {};\n"],
  ["nennt etwas anderes als ja oder nein", "console.log('{}');\n"],
]) {
  test(`Die Auswahl der Website-Tests ${fall}: CI ist rot`, async (t) => {
    const { ciRot, protokoll } = await ciNach(t, "pull_request", { ...ANDERES_GEAENDERT, [WERKZEUG]: inhalt });
    assert.equal(ciRot, true, `Ohne Auswahl weiß niemand, ob die Website-Tests nötig waren:\n${protokoll}`);
  });
}

for (const [anlass, kontext] of [
  ["Beim nächtlichen Lauf", { github: EREIGNISSE.schedule, inputs: HERMES }],
  ["Bei einem Push auf master", { github: EREIGNISSE.push, inputs: HERMES }],
  ["Ruft ein anderes Repo die CI am Pull Request auf,", { github: EREIGNISSE.pull_request, inputs: AUFRUF_EINGABEN }],
  ["Ruft ein anderes Repo die CI in der Merge-Schlange auf,", { github: EREIGNISSE.merge_group, inputs: AUFRUF_EINGABEN }],
]) {
  test(`${anlass} startet weder die Website-Auswahl noch ein Website-Test`, () => {
    const mitErgebnis = { ...kontext, needs: { [AUSWAHL]: { result: "success", outputs: { betroffen: "true" } } } };
    const gestartet = [AUSWAHL, "webtests"].filter((name) => laeuft(job(name).if, mitErgebnis));
    assert.deepEqual(gestartet, []);
  });
}

test("Die Website-Auswahl führt Code aus dem Pull Request aus und hat deshalb nur Leserechte", () => {
  const rechte = Object.values(job(AUSWAHL).permissions ?? WORKFLOW.permissions);
  assert.deepEqual(rechte.filter((recht) => recht !== "read" && recht !== "none"), []);
});
