import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { PRODUKTION_IN_RENDER_GROESSE } from "../last/produktion-soll.js";
import { ZUGAENGE } from "../last/staging-zugaenge.js";
import { bashSchritt, laeuft, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "./workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const LASTLAUF = "scripts/last/staging.mjs";
const EINSPIELEN = "scripts/last/bestand-einspielen.mjs";
const ZUSAMMENFASSUNG_DER_REIHE = "scripts/last/reihe-zusammenfassung.mjs";
const ZUSAMMENFASSUNG_DES_ANSTURMS = "scripts/last/ansturm-lauf.mjs";
const ZURUECKSTELLEN = "scripts/last/modus.mjs normal";
const LAUF_NUMMER = 4711;
const AUSFUEHRBAR = 0o755;
const NACHGESTELLTES_NETZ = new URL("../last/github-jobs-vorspann.mjs", import.meta.url).href;

export const VON_HAND = (was, runId = LAUF_NUMMER, bestand = "S1") => {
  const inputs = { was, alt: "", neu: "", bestand, kaeufer: "1000", groesse: "Produktion" };
  return { github: { event_name: "workflow_dispatch", sha: "kopf", ref: "refs/heads/master", repository: "sundartha/hermes", run_id: runId, run_attempt: "1", event: { inputs } }, inputs };
};
export const NACHTS = (runId = LAUF_NUMMER, termin) => ({ github: { event_name: "schedule", sha: "kopf", ref: "refs/heads/master", repository: "sundartha/hermes", run_id: runId, run_attempt: "1", event: termin === undefined ? {} : { schedule: termin } } });

export const ladeLasttest = () => workflow("lasttest.yml");
export const lastlaufSchritt = (job) => (job.steps ?? []).find(({ run }) => run?.includes(LASTLAUF));

export const spieltEin = ({ run }) => run?.includes(EINSPIELEN) === true;

export function umgebungImSchritt({ ablauf, job, schritt }, lage) {
  const mitAblauf = { ...lage, env: umgebungVon(ablauf, lage) };
  const mitJob = { ...lage, env: { ...mitAblauf.env, ...umgebungVon(job, mitAblauf) } };
  return { ...mitJob.env, ...umgebungVon(schritt, mitJob) };
}

export function artJobs(ablauf, lage = VON_HAND("voll")) {
  const jobs = Object.entries(ablauf.jobs).filter(([, job]) => lastlaufSchritt(job));
  return jobs.map(([name, job]) => ({ name, job, art: umgebungImSchritt({ ablauf, job, schritt: lastlaufSchritt(job) }, lage).ART }));
}

function jobMitProgramm({ jobs }, programm) {
  const [name, job] = Object.entries(jobs).find(([, { steps }]) => steps?.some(({ run }) => run?.includes(programm))) ?? [];
  return job && { name, job };
}

export const zusammenfassungJob = (ablauf) => jobMitProgramm(ablauf, ZUSAMMENFASSUNG_DER_REIHE);

export function zusammenfassungDesAnsturms(ablauf) {
  const treffer = jobMitProgramm(ablauf, ZUSAMMENFASSUNG_DES_ANSTURMS);
  assert.ok(treffer, `der Ablauf „Lasttest“ hat einen Job, der die Durchgänge des Ansturms mit ${ZUSAMMENFASSUNG_DES_ANSTURMS} zusammenfasst`);
  return treffer;
}

export function zurueckstellJob({ jobs }) {
  const treffer = Object.entries(jobs).filter(([, { steps }]) => steps?.some(({ run }) => run?.includes(ZURUECKSTELLEN)));
  assert.equal(treffer.length, 1, "der Ablauf „Lasttest“ hat genau einen Job, der Staging wieder in den Normalmodus stellt");
  const [[name, job]] = treffer;
  return { name, job };
}

const benoetigt = (job) => [job.needs ?? []].flat();

export function vorfahren(jobs, name) {
  const alle = new Set(benoetigt(jobs[name]));
  for (const vorfahr of alle) for (const weiterer of benoetigt(jobs[vorfahr])) alle.add(weiterer);
  return alle;
}

function leseAusgaben(datei) {
  return Object.fromEntries(readFileSync(datei, "utf8").split("\n").filter(Boolean).map((zeile) => zeile.split(/=(.*)/s).slice(0, 2)));
}

function umgebungMitNachgestelltemRender(produktion) {
  const ordner = neuerTempOrdner();
  writeFileSync(join(ordner, "node"), `#!/bin/sh\nexec '${process.execPath}' --import '${NACHGESTELLTES_NETZ}' "$@"\n`, { mode: AUSFUEHRBAR });
  return { PATH: `${ordner}${delimiter}${process.env.PATH}`, TEST_PRODUKTION: JSON.stringify(produktion), TEST_ANFRAGEN_DATEI: join(ordner, "anfragen") };
}

async function fuehreJobMitAusgabenAus(ablauf, job, { lage, produktion }) {
  const netz = umgebungMitNachgestelltemRender(produktion);
  const schritte = {};
  const ausgaben = [];
  for (const schritt of job.steps.filter(({ id, run }) => id && run)) {
    const datei = join(neuerTempOrdner(), "ausgabe");
    writeFileSync(datei, "");
    const umgebung = runnerUmgebung({ ...umgebungImSchritt({ ablauf, job, schritt }, lage), ...netz, GITHUB_OUTPUT: datei });
    const { status, ausgabe } = await bashSchritt(schritt, { cwd: WURZEL, umgebung });
    ausgaben.push(ausgabe);
    if (status !== 0) return { result: "failure", outputs: {}, ausgabe: ausgaben.join("\n") };
    schritte[schritt.id] = { outcome: "success", conclusion: "success", outputs: leseAusgaben(datei) };
  }
  const outputs = Object.entries(job.outputs).map(([name, wert]) => [name, textMitAusdruecken(wert, { ...lage, steps: schritte })]);
  return { result: "success", outputs: Object.fromEntries(outputs) };
}

export async function fahreAblauf(start, { ausgaenge = {}, vonHandAbgebrochenBei, produktion = {}, renderSchluessel = ZUGAENGE.RENDER_API_KEY } = {}) {
  const lage = { ...start, secrets: { RENDER_API_KEY: renderSchluessel } };
  const ablauf = ladeLasttest();
  const { jobs } = ablauf;
  const artVon = new Map(artJobs(ablauf, lage).map(({ name, art }) => [name, art]));
  const ergebnisse = {};
  const gelaufen = [];
  let abgebrochen = false;

  const statusFuer = (name) => {
    const davor = [...vorfahren(jobs, name)].map((vorfahr) => ergebnisse[vorfahr].result);
    return {
      always: () => true,
      cancelled: () => abgebrochen,
      success: () => !abgebrochen && davor.every((ergebnis) => ergebnis === "success"),
      failure: () => davor.includes("failure"),
    };
  };
  const fuehreAus = async (name, umfeld) => {
    const art = artVon.get(name);
    if ((art ?? name) === vonHandAbgebrochenBei) {
      abgebrochen = true;
      return { result: "cancelled", outputs: {} };
    }
    if (jobs[name].outputs && art === undefined) return fuehreJobMitAusgabenAus(ablauf, jobs[name], { lage: umfeld, produktion });
    return { result: ausgaenge[art ?? name] ?? "success", outputs: {} };
  };

  let offen = Object.keys(jobs);
  while (offen.length > 0) {
    const name = offen.find((kandidat) => benoetigt(jobs[kandidat]).every((vorgaenger) => ergebnisse[vorgaenger]));
    if (name === undefined) throw new Error(`Diese Jobs warten auf einen Job, den es nicht gibt, oder aufeinander: ${offen.join(", ")}`);
    offen = offen.filter((anderer) => anderer !== name);
    const umfeld = { ...lage, needs: Object.fromEntries(benoetigt(jobs[name]).map((vorgaenger) => [vorgaenger, ergebnisse[vorgaenger]])) };
    if (!laeuft(jobs[name].if, umfeld, statusFuer(name))) {
      ergebnisse[name] = { result: "skipped", outputs: {} };
      continue;
    }
    gelaufen.push(name);
    ergebnisse[name] = await fuehreAus(name, umfeld);
  }

  const gefahren = gelaufen.filter((name) => artVon.has(name));
  const gleichzeitigMoeglich = gefahren.flatMap((name, stelle) => gefahren.slice(0, stelle).filter((frueher) => !vorfahren(jobs, name).has(frueher)).map((frueher) => `${artVon.get(frueher)} und ${artVon.get(name)}`));
  return { jobs: gelaufen, arten: gefahren.map((name) => artVon.get(name)), gleichzeitigMoeglich, ergebnisse };
}

export async function naechtlicheStarts(beiRender = PRODUKTION_IN_RENDER_GROESSE) {
  const starts = [];
  for (const { cron: termin } of ladeLasttest().on.schedule ?? []) {
    const lage = NACHTS(LAUF_NUMMER, termin);
    starts.push({ termin, lage, ...(await fahreAblauf(lage, beiRender)) });
  }
  return starts;
}

export async function nachbauNachts(beiRender) {
  const starts = await naechtlicheStarts(beiRender);
  const nachbau = starts.filter(({ jobs }) => jobs.includes("vergleich"));
  assert.equal(nachbau.length, 1, `genau ein Termin startet den Vergleich, im Zeitplan stehen: ${starts.map(({ termin }) => termin).join("; ")}`);
  return nachbau[0];
}

export async function reiheNachts() {
  const starts = await naechtlicheStarts();
  const reihen = starts.filter(({ arten }) => arten.length > 0);
  assert.equal(reihen.length, 1, `genau ein Termin startet jede Nacht eine Reihe gegen Staging, im Zeitplan stehen: ${starts.map(({ termin, jobs }) => `„${termin}“ mit ${jobs.join(", ")}`).join("; ")}`);
  return reihen[0];
}
