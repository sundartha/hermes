import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import * as reihenlage from "../helpers/lasttest-reihe.js";
import { EREIGNISSE, GRUEN, ROT, bashSchritt, brichtAb, gruppe, laufendeSchritte, laeuft, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const AUSFUEHRBAR = 0o755;
const PROGRAMM = "scripts/last/vergleich.mjs";
const NUTZT_GEHEIMNIS_ODER_VARIABLE = /\b(secrets|vars)\b/;
const NUTZT_TOKEN = /\bgithub\.token\b/;
const NACHT_ENDET_UTC = 5;
const BELEGEN_STAGING = ["staging.yml", "bestand.yml"];

const nutztAktion = (name) => ({ uses }) => uses?.startsWith(`actions/${name}@`);
const ladeAblauf = () => workflow("lasttest.yml");
const kontext = (inputs, temp = "/tmp") => ({ github: { event_name: "workflow_dispatch", sha: "kopf", ref: "refs/heads/master", repository: "sundartha/hermes", event: { inputs } }, inputs, runner: { temp } });
const nachts = (temp) => ({ github: EREIGNISSE.schedule, runner: { temp } });
const BESTAENDE = ["ohne", "S1", "S2", "S3", "S1:S2", "S1:S3", "S2:S3"];
const VON_HAND = { was: "vergleich", alt: "", neu: "" };

async function startAufruf(inputs, lageBei = (temp) => kontext(inputs, temp)) {
  const ablauf = ladeAblauf();
  const job = ablauf.jobs.vergleich;
  const ordner = neuerTempOrdner();
  const lage = lageBei(ordner);
  assert.ok(laeuft(job.if, lage), "der Job vergleich läuft bei diesem Start");
  const schritt = laufendeSchritte(job, lage).find(({ run }) => run?.includes(PROGRAMM));
  assert.ok(schritt, `der Job vergleich startet ${PROGRAMM}`);
  const aufruf = join(ordner, "aufruf");
  writeFileSync(join(ordner, "node"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${aufruf}'\n`, { mode: AUSFUEHRBAR });
  const umgebung = runnerUmgebung({ ...umgebungVon(ablauf, lage), ...umgebungVon(job, lage), ...umgebungVon(schritt, lage), RUNNER_TEMP: ordner, PATH: `${ordner}${delimiter}${process.env.PATH}` });
  const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return { job, lage, ordner, argumente: readFileSync(aufruf, "utf8").split("\0").slice(0, -1) };
}

function ergebnisordner({ argumente, ordner }) {
  const stelle = argumente.indexOf("--ergebnisse");
  assert.ok(stelle > 0, `der Aufruf nennt den Ordner für die Ergebnisse: ${argumente.join(" ")}`);
  return resolve(ordner, argumente[stelle + 1]);
}

test("Lasttest von Hand: zur Wahl steht der Vergleich, alt und neu dürfen leer bleiben", () => {
  const { was, alt, neu } = ladeAblauf().on.workflow_dispatch.inputs;
  assert.equal(was.type, "choice");
  assert.ok(was.options.includes("vergleich"));
  assert.deepEqual([alt, neu].map(({ required }) => Boolean(required)), [false, false]);
});

const EINGABEN = [
  { fall: "ein Zweig und ein Commit", alt: "feature/probe", neu: "8cfe986b" },
  { fall: "leere Felder", alt: "", neu: "" },
  { fall: "Zeichen, die eine Shell ausführen würde", alt: '$(touch getroffen); "`touch getroffen`', neu: "a b'; exit 9 #" },
];

for (const { fall, alt, neu } of EINGABEN) {
  test(`Lasttest von Hand: ${fall} kommen unverändert beim Vergleich an`, async () => {
    const { argumente } = await startAufruf({ was: "vergleich", alt, neu });
    assert.ok(argumente[0].endsWith(PROGRAMM), argumente.join(" "));
    assert.ok(argumente.includes(`--alt=${alt}`), `alt kommt an: ${JSON.stringify(argumente)}`);
    assert.ok(argumente.includes(`--neu=${neu}`), `neu kommt an: ${JSON.stringify(argumente)}`);
  });
}

test("Lasttest von Hand: als Bestand stehen ohne, eine Stufe und je zwei Stufen zur Wahl, vorausgewählt ist ohne", () => {
  const { bestand } = ladeAblauf().on.workflow_dispatch.inputs;
  assert.equal(bestand?.type, "choice", "es gibt die Auswahl bestand");
  assert.deepEqual(bestand.options, BESTAENDE);
  assert.equal(bestand.default ?? bestand.options[0], "ohne");
});

for (const bestand of BESTAENDE) {
  test(`Lasttest von Hand: der Bestand ${bestand} kommt unverändert beim Vergleich an`, async () => {
    const { argumente } = await startAufruf({ ...VON_HAND, bestand });
    assert.ok(argumente.includes(`--bestand=${bestand}`), JSON.stringify(argumente));
  });
}

test("Lasttest: der Vergleich und die Reihe gegen Staging starten je einmal jede Nacht von selbst", async () => {
  const starts = await reihenlage.naechtlicheStarts();
  for (const { termin } of starts) assert.match(termin, /^\d{1,2} \d{1,2} \* \* \*$/, "der Termin gilt einmal an jedem Tag");
  const vergleiche = starts.filter(({ jobs }) => jobs.includes("vergleich"));
  assert.equal(vergleiche.length, 1, `genau ein Termin startet den Vergleich, im Zeitplan stehen: ${starts.map(({ termin }) => termin).join("; ")}`);
  const [, stunde] = vergleiche[0].termin.split(" ");
  assert.ok(Number(stunde) < NACHT_ENDET_UTC, `der Vergleich liegt in Deutschland in der Nacht, war: ${vergleiche[0].termin} UTC`);
  const reihe = await reihenlage.reiheNachts();
  assert.equal(starts.length, 2, `kein weiterer Termin neben „${vergleiche[0].termin}“ und „${reihe.termin}“`);
});

test("Lasttest: nachts läuft der Vergleich ohne Angaben, also mit Produktion und Stand des Laufs", async () => {
  const { argumente } = await startAufruf({}, nachts);
  assert.ok(argumente[0].endsWith(PROGRAMM), argumente.join(" "));
  assert.deepEqual(argumente.filter((argument) => /^--(alt|neu|bestand)=./.test(argument)), [], "der Zeitplan nennt keinen Stand und keinen Bestand");
});

for (const [ausgang, status] of Object.entries({ grün: GRUEN, rot: ROT })) {
  test(`Lasttest: endet der Vergleich ${ausgang}, liegt sein Ergebnisordner als Artefakt lasttest-vergleich am Lauf`, async () => {
    const aufruf = await startAufruf(VON_HAND);
    const schritte = laufendeSchritte(aufruf.job, aufruf.lage, status);
    const ablage = schritte.filter(nutztAktion("upload-artifact"));
    assert.deepEqual(ablage.map((schritt) => schritt.with.name), ["lasttest-vergleich"]);
    const [{ with: angaben }] = ablage;
    const abgelegt = textMitAusdruecken(angaben.path, aufruf.lage).trim();
    assert.equal(resolve(aufruf.ordner, abgelegt), ergebnisordner(aufruf));
  });
}

test("Lasttest: er findet jeden Zweig und jeden Tag, weil der Checkout die ganze Geschichte holt", () => {
  const { steps } = ladeAblauf().jobs.vergleich;
  const checkout = steps.find(nutztAktion("checkout"));
  assert.equal(Number(checkout.with["fetch-depth"]), 0);
  assert.equal(checkout.with["persist-credentials"], false, "der gemessene Code findet kein Token im ausgecheckten Repo");
});

const laedtErgebnisse = (ablauf) => [...reihenlage.artJobs(ablauf).map(({ name }) => name), reihenlage.zusammenfassungJob(ablauf)?.name];

test("Lasttest: der Vergleich nutzt kein Geheimnis und keine Variable, und der Ablauf darf im Repo nur lesen", () => {
  const ablauf = ladeAblauf();
  assert.doesNotMatch(JSON.stringify(ablauf.jobs.vergleich), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  assert.deepEqual(ablauf.permissions, { contents: "read" });
  const mitEigenenRechten = ["vergleich", ...laedtErgebnisse(ablauf)];
  for (const [name, job] of Object.entries(ablauf.jobs)) {
    if (!mitEigenenRechten.includes(name)) assert.deepEqual(job.permissions ?? ablauf.permissions, { contents: "read" }, name);
    assert.equal(job.environment, undefined, "eine Umgebung brächte eigene Geheimnisse und Freigaben mit");
  }
});

test("Lasttest: der Vergleich darf zusätzlich die Artefakte des Repos lesen, und nur der Schritt, der ihn startet, bekommt das Token", () => {
  const ablauf = ladeAblauf();
  const { steps, permissions, ...job } = ablauf.jobs.vergleich;
  assert.deepEqual(permissions, { contents: "read", actions: "read" });
  assert.deepEqual(steps.filter((schritt) => NUTZT_TOKEN.test(JSON.stringify(schritt))).map(({ run }) => run?.includes(PROGRAMM)), [true]);
  assert.equal(steps.find(({ run }) => run?.includes(PROGRAMM)).env.GH_TOKEN, "${{ github.token }}", "gh liest das Token aus GH_TOKEN");
  assert.doesNotMatch(JSON.stringify([job, ablauf.env ?? {}]), NUTZT_TOKEN);
});

test("Lasttest: die Arten und die Zusammenfassung der Reihe dürfen zusätzlich Läufe und ihre Artefakte lesen, und schreiben dürfen sie nichts", () => {
  const ablauf = ladeAblauf();
  for (const name of laedtErgebnisse(ablauf)) assert.deepEqual(ablauf.jobs[name].permissions, { contents: "read", actions: "read" }, name);
});

function gruppen(ablauf, lage) {
  const alle = [ablauf, ...Object.values(ablauf.jobs)].map(({ concurrency }) => concurrency).filter(Boolean);
  return alle.map((eintrag) => gruppe(typeof eintrag === "string" ? { group: eintrag } : eintrag, lage));
}

const VERGLEICHE = [
  ["von Hand", reihenlage.VON_HAND("vergleich", 1), reihenlage.VON_HAND("vergleich", 2)],
  ["nachts", reihenlage.NACHTS(1), reihenlage.NACHTS(2)],
];

for (const [start, lage, weiterer] of VERGLEICHE) {
  test(`Lasttest: der Vergleich ${start} startet sofort, auch während ein anderer Ablauf oder eine Reihe Staging belegt oder ein zweiter Vergleich läuft`, () => {
    const belegt = [...BELEGEN_STAGING.flatMap((datei) => gruppen(workflow(datei), lage)), ...gruppen(ladeAblauf(), reihenlage.VON_HAND("voll")), ...gruppen(ladeAblauf(), weiterer)];
    assert.ok(belegt.includes("staging-belegt"), "die Abläufe für Staging belegen eine Gruppe");
    const eigene = gruppen(ladeAblauf(), lage);
    assert.deepEqual(eigene.filter((name) => belegt.includes(name)), []);
  });
}

test("Lasttest: nachts belegt die Reihe Staging wie Deploy und Bestand, der Vergleich startet trotzdem ohne zu warten", async () => {
  const ablauf = ladeAblauf();
  const reihe = await reihenlage.reiheNachts();
  const belegt = BELEGEN_STAGING.flatMap((datei) => gruppen(workflow(datei), reihe.lage));
  const [eigene] = gruppen(ablauf, reihe.lage);
  assert.equal(eigene, "staging-belegt", "sonst laufen Deploy und Last nachts zugleich auf Staging");
  assert.ok(belegt.includes(eigene), belegt.join(", "));
  assert.equal(brichtAb(ablauf.concurrency, reihe.lage), false, "die Reihe darf einen laufenden Deploy nicht abbrechen");
  const vergleiche = (await reihenlage.naechtlicheStarts()).filter(({ jobs }) => jobs.includes("vergleich"));
  assert.ok(vergleiche.length > 0, "der Vergleich läuft nachts");
  for (const { lage } of vergleiche) assert.deepEqual(gruppen(ablauf, lage).filter((name) => [...belegt, eigene].includes(name)), []);
});

test("Lasttest: kein anderer Ablauf fährt einen Lastlauf gegen Staging", () => {
  const ablaeufe = readdirSync(new URL("../../.github/workflows/", import.meta.url)).filter((datei) => /\.ya?ml$/.test(datei));
  const mitLastlauf = ablaeufe.filter((datei) => Object.values(workflow(datei).jobs).some(reihenlage.lastlaufSchritt));
  assert.deepEqual(mitLastlauf, ["lasttest.yml"]);
});
