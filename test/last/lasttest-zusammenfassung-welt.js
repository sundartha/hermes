import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, fahreAblauf, ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND, zusammenfassungJob } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { COMMIT } from "./staging-zugaenge.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const VORSPANN = new URL("./github-jobs-vorspann.mjs", import.meta.url).href;
const AUSFUEHRBAR = 0o755;
const LAUF_TOKEN = "lauf-token-nur-im-test";
const ERSTER_ART_JOB = 100;
const ERSTER_ANDERER_JOB = 900;
const SPALTEN = 6;
export const LAUF = "https://github.com/sundartha/hermes/actions/runs/4711";
export const VOLL = ["kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen", "grenzen"];
export const ART_IM_TEXT = new RegExp(`\\b(${VOLL.join("|")})\\b`, "g");

export const linkZumJob = (art) => `${LAUF}/job/${ERSTER_ART_JOB + VOLL.indexOf(art)}`;

function legeArtefakteAb({ ergebnisse, angaben, ordner, ergebnisName }) {
  const passt = new RegExp(`^${angaben.pattern.replaceAll("*", ".*")}$`);
  const arten = Object.keys(ergebnisse).filter((art) => ergebnisse[art] && passt.test(`lasttest-${art}`));
  const ohneUnterordner = angaben["merge-multiple"] || arten.length === 1;
  for (const art of arten) {
    const ziel = resolve(ordner, angaben.path ?? ".", ohneUnterordner ? "." : `lasttest-${art}`);
    mkdirSync(ziel, { recursive: true });
    const { hochgeladen } = ergebnisse[art];
    if (hochgeladen) {
      for (const [name, inhalt] of Object.entries(hochgeladen)) writeFileSync(join(ziel, name), inhalt);
      continue;
    }
    writeFileSync(join(ziel, ergebnisName), JSON.stringify({ art, commit: COMMIT, ...ergebnisse[art] }));
    if (art === "stress") writeFileSync(join(ziel, "kapazitaetskurve.json"), JSON.stringify([{ anrufeJeMinute: 5 }]));
  }
}

function jobsLautGithub(ablauf, lage) {
  const arten = new Map(artJobs(ablauf).map(({ name, art }) => [name, art]));
  const jobs = Object.entries(ablauf.jobs).map(([name, job], stelle) => ({
    id: stelle,
    name: textMitAusdruecken(job.name ?? name, lage),
    html_url: arten.has(name) ? linkZumJob(arten.get(name)) : `${LAUF}/job/${ERSTER_ANDERER_JOB + stelle}`,
  }));
  return { total_count: jobs.length, jobs: jobs.reverse() };
}

function nameDerErgebnisdatei(ablauf, lage) {
  const [{ job }] = artJobs(ablauf);
  return basename(umgebungImSchritt({ ablauf, job, schritt: lastlaufSchritt(job) }, lage).ERGEBNIS_DATEI);
}

function bereiteRunnerVor({ ablauf, lage, ordner, github }) {
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  writeFileSync(join(programme, "node"), `#!/bin/sh\nskript="$1"\nshift\nexec '${process.execPath}' --import '${VORSPANN}' "${WURZEL}/$skript" "$@"\n`, { mode: AUSFUEHRBAR });
  const seite = join(ordner, "seite.md");
  writeFileSync(seite, "");
  const jobsDatei = join(ordner, "jobs.json");
  writeFileSync(jobsDatei, JSON.stringify(jobsLautGithub(ablauf, lage)));
  const vomRunner = {
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "4711",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_SHA: COMMIT,
    GITHUB_STEP_SUMMARY: seite,
  };
  const vomTest = { TEST_JOBS_DATEI: jobsDatei, TEST_GITHUB: github, TEST_LAUF_TOKEN: LAUF_TOKEN, PATH: `${programme}${delimiter}${process.env.PATH}` };
  return { seite, umgebungFuer: (schritt, job) => runnerUmgebung({ ...vomRunner, ...umgebungImSchritt({ ablauf, job, schritt }, lage), ...vomTest }) };
}

async function fuehreSchritteAus({ job, lage, lade, starte }) {
  let status = GRUEN;
  for (const schritt of job.steps) {
    if (!laeuft(schritt.if, lage, status)) continue;
    if (schritt.run) await starte(schritt);
    const gelungen = !schritt.uses?.startsWith("actions/download-artifact@") || lade(schritt.with);
    if (!gelungen && !schritt["continue-on-error"]) status = ROT;
  }
  return status;
}

async function fahreReiheBisZurZusammenfassung(was, optionen) {
  const ablauf = ladeLasttest();
  const { name, job } = zusammenfassungJob(ablauf) ?? {};
  assert.ok(job, "der Ablauf „Lasttest“ hat einen Job, der die Ergebnisse der Reihe lädt und zusammenfasst");
  const start = VON_HAND(was);
  const reihe = await fahreAblauf(start, optionen);
  assert.ok(reihe.jobs.includes(name), `nach der Reihe läuft die Zusammenfassung, gelaufen sind: ${reihe.jobs.join(", ")}`);
  const needs = Object.fromEntries([job.needs].flat().map((davor) => [davor, reihe.ergebnisse[davor]]));
  for (const eintrag of artJobs(ablauf)) assert.ok(needs[eintrag.name], `die Zusammenfassung wartet auf ${eintrag.art}`);
  return { ablauf, job, start, needs };
}

export async function fasseZusammen(was, { ergebnisse = {}, github = "antwortet", ladenScheitert = false, ...optionen } = {}) {
  const { ablauf, job, start, needs } = await fahreReiheBisZurZusammenfassung(was, optionen);
  const ordner = neuerTempOrdner();
  const lage = { ...start, github: { ...start.github, sha: COMMIT, token: LAUF_TOKEN, server_url: "https://github.com", workspace: ordner }, needs, runner: { temp: ordner } };
  const { seite, umgebungFuer } = bereiteRunnerVor({ ablauf, lage, ordner, github });
  const lade = (angaben) => {
    if (!ladenScheitert) legeArtefakteAb({ ergebnisse, angaben, ordner, ergebnisName: nameDerErgebnisdatei(ablauf, lage) });
    return !ladenScheitert;
  };
  const starte = async (schritt) => {
    const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung: umgebungFuer(schritt, job) });
    assert.equal(lauf.status, 0, `die Zusammenfassung färbt den Lauf nicht rot: ${lauf.ausgabe}`);
  };
  assert.equal(await fuehreSchritteAus({ job, lage, lade, starte }), GRUEN, "scheitert das Laden der Ergebnisse, färbt das den Lauf nicht rot");
  return liesSeite(readFileSync(seite, "utf8"));
}

export function ohneAuszeichnung(text) {
  const ohneZeichen = text.replace(/<br\s*\/?>/g, " ").replace(/[`*]/g, "");
  return ohneZeichen.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
}

export function zellen(zeile) {
  const innen = zeile.trim().replace(/^\||\|$/g, "");
  return innen.split(/(?<!\\)\|/).map(ohneAuszeichnung);
}

const artIn = (zeile) => zeile.match(ART_IM_TEXT)?.[0];

function liesVerlauf(zeilen) {
  const ueberschrift = zeilen.findIndex((zeile) => /^#*\s*Verlauf\b/.test(zeile));
  if (ueberschrift === -1) return [];
  const danach = zeilen.slice(ueberschrift + 1);
  const ende = danach.findIndex((zeile, stelle) => zeile === "" && danach.slice(0, stelle).some(artIn));
  return danach.slice(0, ende === -1 ? undefined : ende).filter(artIn).map((zeile) => ({ art: artIn(zeile), text: zeile }));
}

function liesSeite(roh) {
  const zeilen = roh.split("\n");
  const anfang = zeilen.findIndex((zeile) => zeile.startsWith("|"));
  assert.notEqual(anfang, -1, `auf der Seite steht eine Tabelle, war: ${JSON.stringify(roh)}`);
  const laenge = zeilen.slice(anfang).findIndex((zeile) => zeile.trim() === "");
  const tabelle = zeilen.slice(anfang, laenge === -1 ? undefined : anfang + laenge);
  const [kopf, , ...inhalt] = tabelle.map(zellen);
  for (const zeile of [kopf, ...inhalt]) assert.equal(zeile.length, SPALTEN, `jede Zeile hat Art, Urteil, Fehlerquote, verlorene Anrufe, langsamste Route und Link: ${zeile.join(" | ")}`);
  const reihe = inhalt.map(([art, urteil, fehlerquote, verlorene, route, link]) => ({ art: art.match(ART_IM_TEXT)?.[0], urteil: urteil.replace(/^[^\p{L}]+/u, ""), fehlerquote, verlorene, route, link }));
  const ausserhalb = [...zeilen.slice(0, anfang), ...zeilen.slice(anfang + tabelle.length)].map(ohneAuszeichnung);
  return {
    text: ohneAuszeichnung(roh),
    kopf: zeilen.slice(0, anfang).join("\n"),
    ausserhalb,
    verlauf: liesVerlauf(ausserhalb),
    arten: reihe.map(({ art }) => art),
    zeile: (art) => reihe.find((eintrag) => eintrag.art === art),
  };
}
