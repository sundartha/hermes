import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { test } from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { arbeitsplatz, jobAusfuehren } from "../helpers/workflow-aufruf.js";
import { mitSchrittenDerBauAktion } from "../helpers/website-bau-aktion.js";
import { PRODUKTION_IN_RENDER_GROESSE } from "../last/produktion-soll.js";
import * as reihenlage from "../helpers/lasttest-reihe.js";
import { EREIGNISSE, GRUEN, ROT, bashSchritt, brichtAb, gruppe, laufendeSchritte, laeuft, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const AUSFUEHRBAR = 0o755;
const PROGRAMM = "scripts/last/vergleich.mjs";
const VERGLEICH = { name: "vergleich", programm: PROGRAMM };
const ANSTURM = { name: "ansturm", programm: "scripts/last/ansturm.mjs" };
const LASTTREIBER_HOECHSTENS_MIN = 62;
const NUTZT_GEHEIMNIS_ODER_VARIABLE = /\b(secrets|vars)\b/;
const NUTZT_TOKEN = /\bgithub\.token\b/;
const NACHT_ENDET_UTC = 5;
const KOMMENTAR_JOB = "skalieren_kommentar";

const nutztAktion = (name) => ({ uses }) => uses?.startsWith(`actions/${name}@`);
const ladeAblauf = () => workflow("lasttest.yml");
const kontext = (inputs, temp = "/tmp") => ({ matrix: { durchgang: 3 }, github: { event_name: "workflow_dispatch", sha: "kopf", ref: "refs/heads/master", repository: "sundartha/hermes", event: { inputs } }, inputs, runner: { temp } });
const nachts = (temp) => ({ github: EREIGNISSE.schedule, runner: { temp } });
const BESTAENDE = ["ohne", "S1", "S2", "S3", "S1:S2", "S1:S3", "S2:S3"];
const VON_HAND = { was: "vergleich", alt: "", neu: "" };
const ANSTURM_VON_HAND = { ...VON_HAND, was: "ansturm", bestand: "S1", kaeufer: "1000", groesse: "Produktion" };
const PRODUKTION = { server: { anzahl: 2, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 0.1, speicherMb: 256 } };

async function startAufruf(inputs, { lageBei = (temp) => kontext(inputs, temp), gesucht: { name, programm } = VERGLEICH } = {}) {
  const ablauf = ladeAblauf();
  const job = ablauf.jobs[name];
  assert.ok(job, `der Ablauf „Lasttest“ hat einen Job ${name}`);
  const ordner = neuerTempOrdner();
  const lage = lageBei(ordner);
  assert.ok(laeuft(job.if, lage), `der Job ${name} läuft bei diesem Start`);
  const schritt = laufendeSchritte(job, lage).find(({ run }) => run?.includes(programm));
  assert.ok(schritt, `der Job ${name} startet ${programm}`);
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

test("Lasttest von Hand: als Bestand stehen ohne, eine Stufe und je zwei Stufen zur Wahl, vorausgewählt ist S1", () => {
  const { bestand } = ladeAblauf().on.workflow_dispatch.inputs;
  assert.equal(bestand?.type, "choice", "es gibt die Auswahl bestand");
  assert.deepEqual(bestand.options, BESTAENDE);
  assert.equal(bestand.default ?? bestand.options[0], "S1");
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
  const { argumente } = await startAufruf({}, { lageBei: nachts });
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

test("Ansturm von Hand: ohne eigene Angabe kaufen 1000 Käufer", () => {
  const { on: ausloeser } = ladeAblauf();
  const { kaeufer } = ausloeser.workflow_dispatch.inputs;
  assert.ok(kaeufer, "es gibt die Eingabe kaeufer");
  assert.equal(String(kaeufer.default), "1000");
});

const KAEUFER_ANGABEN = [
  { fall: "eine Zahl", kaeufer: "250" },
  { fall: "eine negative Zahl", kaeufer: "-1" },
  { fall: "ein leeres Feld", kaeufer: "" },
  { fall: "Zeichen, die eine Shell ausführen würde", kaeufer: '$(touch getroffen); "`touch getroffen`\' ; exit 9 #' },
];

for (const { fall, kaeufer } of KAEUFER_ANGABEN) {
  test(`Ansturm von Hand: ${fall} als Zahl der Käufer kommt unverändert beim Programm an`, async () => {
    const { argumente } = await startAufruf({ ...ANSTURM_VON_HAND, kaeufer }, { gesucht: ANSTURM });
    assert.ok(argumente[0].endsWith(ANSTURM.programm), argumente.join(" "));
    assert.ok(argumente.includes(`--kaeufer=${kaeufer}`), `die Zahl der Käufer kommt an: ${JSON.stringify(argumente)}`);
  });
}

test("Ansturm von Hand: als Größe stehen nur die Produktion und 3 Server mit einer Datenbank mit 1 Kern zur Wahl, vorausgewählt ist die Produktion", () => {
  const { groesse } = ladeAblauf().on.workflow_dispatch.inputs;
  assert.equal(groesse?.type, "choice", "es gibt die Auswahl groesse");
  assert.deepEqual(groesse.options, ["Produktion", "3 Server, Datenbank mit 1 Kern"]);
  assert.equal(groesse.default, "Produktion");
});

for (const { wahl, gemessen } of [
  { wahl: "Produktion", gemessen: PRODUKTION },
  { wahl: "3 Server, Datenbank mit 1 Kern", gemessen: { server: { anzahl: 3, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 1, speicherMb: 4096 } } },
]) {
  test(`Ansturm von Hand: mit der Größe „${wahl}“ misst er ${gemessen.server.anzahl} Server und eine Datenbank mit ${gemessen.datenbank.cpu} CPU, während Render für die Produktion 2 Server und 0,1 CPU meldet`, async () => {
    const vonHand = reihenlage.VON_HAND("ansturm");
    const inputs = { ...ANSTURM_VON_HAND, groesse: wahl };
    const { ergebnisse } = await reihenlage.fahreAblauf({ github: { ...vonHand.github, event: { inputs } }, inputs }, PRODUKTION_IN_RENDER_GROESSE);
    const lageBei = (temp) => ({ ...kontext(inputs, temp), needs: ergebnisse });
    const { argumente } = await startAufruf(inputs, { gesucht: ANSTURM, lageBei });
    const angaben = argumente.filter((argument) => argument.startsWith("--groesse="));
    assert.equal(angaben.length, 1, `das Programm bekommt die Größe als --groesse=<JSON>: ${JSON.stringify(argumente)}`);
    assert.deepEqual(JSON.parse(angaben[0].replace("--groesse=", "")), gemessen);
  });
}

test("Ansturm in der Nacht: jeder Durchgang schickt 1000 Käufer durch einen Nachbau in der Größe, die Render für die Produktion meldet", async () => {
  const { lage, ergebnisse } = await reihenlage.nachbauNachts();
  const lageBei = (temp) => ({ ...lage, matrix: { durchgang: 3 }, needs: ergebnisse, runner: { temp } });
  const { argumente } = await startAufruf({}, { gesucht: ANSTURM, lageBei });
  assert.ok(argumente.includes("--kaeufer=1000"), JSON.stringify(argumente));
  assert.ok(argumente.includes(`--groesse=${JSON.stringify(PRODUKTION)}`), JSON.stringify(argumente));
});

for (const [ausgang, status] of Object.entries({ grün: GRUEN, rot: ROT })) {
  test(`Ansturm: endet Durchgang 3 ${ausgang}, liegt sein Ergebnisordner als eigenes Artefakt lasttest-ansturm-durchgang-3 am Lauf`, async () => {
    const aufruf = await startAufruf(ANSTURM_VON_HAND, { gesucht: ANSTURM });
    const ablage = laufendeSchritte(aufruf.job, aufruf.lage, status).filter(nutztAktion("upload-artifact"));
    assert.deepEqual(ablage.map((schritt) => textMitAusdruecken(schritt.with.name, aufruf.lage)), ["lasttest-ansturm-durchgang-3"]);
    const [{ with: angaben }] = ablage;
    const abgelegt = resolve(aufruf.ordner, textMitAusdruecken(angaben.path, aufruf.lage).trim());
    assert.doesNotMatch(relative(abgelegt, ergebnisordner(aufruf)), /^\.\./, `${abgelegt} enthält den Ergebnisordner ${ergebnisordner(aufruf)}`);
  });
}

const NPM_BAUT = `case "$*" in
*"run build"*)
  echo "Website gebaut für $PUBLIC_GATEWAY_URL" >> "$PROTOKOLL"
  mkdir -p "$GITHUB_WORKSPACE/apps/web/dist"
  touch "$GITHUB_WORKSPACE/apps/web/dist/index.html" ;;
esac`;
const NODE_STARTET = `if [ -f apps/web/dist/index.html ]; then echo "Ansturm startet mit der Website aus apps/web/dist" >> "$PROTOKOLL"
else echo "Ansturm startet ohne Website" >> "$PROTOKOLL"
fi`;

test("Ansturm: vor der Messung baut der Job die Website des Laufs mit derselben Adresse wie die Produktion", async (t) => {
  const { ansturm } = ladeAblauf().jobs;
  const installiert = ansturm.steps.find(({ uses }) => uses === "./.github/actions/node-npm-ci");
  assert.notEqual(String(installiert.with?.web), "false", "der Job installiert auch die Pakete unter apps/web, sonst fehlt das Programm zum Bauen");
  const platz = arbeitsplatz("ansturm-website");
  t.after(platz.aufraeumen);
  for (const [befehl, skript] of Object.entries({ npm: NPM_BAUT, node: NODE_STARTET })) {
    writeFileSync(join(platz.bin, befehl), `#!/usr/bin/env bash\n${skript}\n`, { mode: AUSFUEHRBAR });
  }
  const protokoll = join(platz.ordner, "protokoll");
  const ablauf = { jobs: { ansturm: mitSchrittenDerBauAktion(ansturm) } };
  const { rot } = await jobAusfuehren(ablauf, "ansturm", { kontext: kontext(ANSTURM_VON_HAND), platz, zusatzUmgebung: { PROTOKOLL: protokoll } });
  assert.equal(rot, false);
  assert.deepEqual(readFileSync(protokoll, "utf8").trim().split("\n"), ["Website gebaut für https://app.sundartha.com", "Ansturm startet mit der Website aus apps/web/dist"]);
});

test("Ansturm: GitHub bricht den Job nicht ab, solange Käufer noch bis zu 62 Minuten auf ihre Rufnummer warten", () => {
  const { ansturm } = ladeAblauf().jobs;
  const frist = ansturm?.["timeout-minutes"];
  assert.ok(frist > LASTTREIBER_HOECHSTENS_MIN, `der Aufbau und bis zu ${LASTTREIBER_HOECHSTENS_MIN} Minuten Last passen in die Frist, sie war ${frist} Minuten`);
});

test("Ansturm: der Job, der misst, bekommt kein Geheimnis, keine Variable und kein Token und darf im Repo nur lesen", () => {
  const ablauf = ladeAblauf();
  const { ansturm } = ablauf.jobs;
  assert.ok(ansturm, "der Ablauf „Lasttest“ hat einen Job ansturm");
  assert.doesNotMatch(JSON.stringify(ansturm), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  assert.doesNotMatch(JSON.stringify(ansturm), NUTZT_TOKEN);
  assert.deepEqual(ansturm.permissions ?? ablauf.permissions, { contents: "read" });
  const checkout = ansturm.steps.find(nutztAktion("checkout"));
  assert.equal(checkout.with["persist-credentials"], false, "der gemessene Code findet kein Token im ausgecheckten Repo");
});

test("Lasttest: er findet jeden Zweig und jeden Tag, weil der Checkout die ganze Geschichte holt", () => {
  const { steps } = ladeAblauf().jobs.vergleich;
  const checkout = steps.find(nutztAktion("checkout"));
  assert.equal(Number(checkout.with["fetch-depth"]), 0);
  assert.equal(checkout.with["persist-credentials"], false, "der gemessene Code findet kein Token im ausgecheckten Repo");
});

const laedtErgebnisse = (ablauf) => [...reihenlage.artJobs(ablauf).map(({ name }) => name), reihenlage.zusammenfassungJob(ablauf)?.name, reihenlage.zusammenfassungDesAnsturms(ablauf).name];

test("Lasttest: der Vergleich nutzt kein Geheimnis und keine Variable, und der Ablauf darf im Repo nur lesen", () => {
  const ablauf = ladeAblauf();
  assert.doesNotMatch(JSON.stringify(ablauf.jobs.vergleich), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  assert.deepEqual(ablauf.permissions, { contents: "read" });
  const mitEigenenRechten = ["vergleich", KOMMENTAR_JOB, ...laedtErgebnisse(ablauf)];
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

test("Lasttest: die Arten und die Zusammenfassungen von Reihe und Ansturm dürfen zusätzlich Läufe und ihre Artefakte lesen, und schreiben dürfen sie nichts", () => {
  const ablauf = ladeAblauf();
  for (const name of laedtErgebnisse(ablauf)) assert.deepEqual(ablauf.jobs[name].permissions, { contents: "read", actions: "read" }, name);
});

test("Lasttest: nur der Job, der das Ergebnis von skalieren kommentiert, darf schreiben, und zwar nur an Issues, er bekommt keinen Zugang zu Staging, und nur sein eigener Schritt sieht das Token", () => {
  const { jobs, permissions } = ladeAblauf();
  const schreibende = Object.entries(jobs).filter(([, job]) => /write/.test(JSON.stringify(job.permissions ?? permissions)));
  assert.deepEqual(schreibende.map(([name]) => name), [KOMMENTAR_JOB]);
  const [[, { steps, ...job }]] = schreibende;
  assert.deepEqual(job.permissions, { contents: "read", actions: "read", issues: "write" });
  assert.doesNotMatch(JSON.stringify([job, steps]), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  assert.deepEqual(steps.filter((schritt) => NUTZT_TOKEN.test(JSON.stringify(schritt))).map(({ run }) => /^node scripts\/last\//.test(run ?? "")), [true]);
  assert.doesNotMatch(JSON.stringify(job), NUTZT_TOKEN);
  assert.equal(steps.find(nutztAktion("checkout")).with["persist-credentials"], false, "das Token bleibt nicht im ausgecheckten Repo liegen");
});

test("Ansturm: die Zusammenfassung bekommt kein Geheimnis und keine Variable, und nur der Schritt, der mit früheren Läufen vergleicht, bekommt das Token", () => {
  const ablauf = ladeAblauf();
  const { steps, ...job } = reihenlage.zusammenfassungDesAnsturms(ablauf).job;
  assert.doesNotMatch(JSON.stringify([job, steps]), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  const mitToken = steps.filter((schritt) => NUTZT_TOKEN.test(JSON.stringify(schritt)));
  assert.deepEqual(mitToken.map(({ run }) => run?.includes("scripts/last/ansturm-lauf.mjs")), [true]);
  assert.equal(mitToken[0].env.GITHUB_TOKEN, "${{ github.token }}", "die Abfrage der früheren Läufe und gh lesen das Token aus GITHUB_TOKEN");
  assert.doesNotMatch(JSON.stringify([job, ablauf.env ?? {}]), NUTZT_TOKEN);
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
    const belegt = [...gruppen(workflow("staging.yml"), lage), ...gruppen(ladeAblauf(), reihenlage.VON_HAND("voll")), ...gruppen(ladeAblauf(), weiterer)];
    assert.ok(belegt.includes("staging-belegt"), "die Abläufe für Staging belegen eine Gruppe");
    const eigene = gruppen(ladeAblauf(), lage);
    assert.deepEqual(eigene.filter((name) => belegt.includes(name)), []);
  });
}

test("Ansturm von Hand: er wartet nicht auf Staging und belegt es nicht", () => {
  const lage = reihenlage.VON_HAND("ansturm");
  const belegt = [...gruppen(workflow("staging.yml"), lage), ...gruppen(ladeAblauf(), reihenlage.VON_HAND("voll"))];
  assert.ok(belegt.includes("staging-belegt"), "die Abläufe für Staging belegen eine Gruppe");
  assert.deepEqual(gruppen(ladeAblauf(), lage).filter((name) => belegt.includes(name)), []);
});

test("Lasttest: nachts belegt die Reihe Staging wie der Deploy, der Vergleich startet trotzdem ohne zu warten", async () => {
  const ablauf = ladeAblauf();
  const reihe = await reihenlage.reiheNachts();
  const belegt = gruppen(workflow("staging.yml"), reihe.lage);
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
