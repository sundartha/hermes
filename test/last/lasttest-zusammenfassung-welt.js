import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, fahreAblauf, ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND, zusammenfassungJob } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { COMMIT, ZUGAENGE } from "./staging-zugaenge.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const VORSPANN = new URL("./github-jobs-vorspann.mjs", import.meta.url).href;
const AUSFUEHRBAR = 0o755;
export const LAUF_TOKEN = "lauf-token-nur-im-test";
const ERSTER_ART_JOB = 100;
const ERSTER_ANDERER_JOB = 900;
const { STAGING_METRIK_URL, STAGING_METRIK_TOKEN } = ZUGAENGE;
const METRIK_ZUGAENGE = { STAGING_METRIK_URL, STAGING_METRIK_TOKEN };
const SPALTEN = 6;
const ANGABEN = { serverPlan: /server/i, instanzen: /instanz/i, datenbankPlan: /datenbank/i, commit: /commit/i };
const FETT = /\*\*|__|<(strong|b)>/;
const WORT_FUER_UNTERSCHIED = /abweich|weicht|ander|unterschied|ungleich|verschieden/i;
export const LAUF = "https://github.com/sundartha/hermes/actions/runs/4711";
export const VOLL = ["kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen", "grenzen"];
const ALLE_ARTEN = [...VOLL, "skalieren"];
export const ART_IM_TEXT = new RegExp(`\\b(${ALLE_ARTEN.join("|")})\\b`, "g");

export const linkZumJob = (art) => `${LAUF}/job/${ERSTER_ART_JOB + ALLE_ARTEN.indexOf(art)}`;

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

export function bereiteRunnerVor({ ablauf, lage, ordner, github, produktion, grafana }) {
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  writeFileSync(join(programme, "node"), `#!/bin/sh\nskript="$1"\nshift\nexec '${process.execPath}' --import '${VORSPANN}' "${WURZEL}/$skript" "$@"\n`, { mode: AUSFUEHRBAR });
  const seite = join(ordner, "seite.md");
  writeFileSync(seite, "");
  const jobsDatei = join(ordner, "jobs.json");
  writeFileSync(jobsDatei, JSON.stringify(jobsLautGithub(ablauf, lage)));
  const anfragenDatei = join(ordner, "anfragen");
  const vomRunner = {
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "4711",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_SHA: COMMIT,
    GITHUB_STEP_SUMMARY: seite,
  };
  const vomTest = { TEST_JOBS_DATEI: jobsDatei, TEST_GITHUB: github, TEST_LAUF_TOKEN: LAUF_TOKEN, TEST_PRODUKTION: JSON.stringify(produktion), TEST_ANFRAGEN_DATEI: anfragenDatei, ...(grafana && { TEST_GRAFANA: new URL(grafana.adresse).origin, TEST_JETZT_MS: String(grafana.jetztMs) }), PATH: `${programme}${delimiter}${process.env.PATH}` };
  return { seite, anfragenDatei, umgebungFuer: (schritt, job) => runnerUmgebung({ ...vomRunner, ...umgebungImSchritt({ ablauf, job, schritt }, lage), ...vomTest }) };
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

async function fahreReiheBisZurZusammenfassung(start, optionen) {
  const ablauf = ladeLasttest();
  const { name, job } = zusammenfassungJob(ablauf) ?? {};
  assert.ok(job, "der Ablauf „Lasttest“ hat einen Job, der die Ergebnisse der Reihe lädt und zusammenfasst");
  const reihe = await fahreAblauf(start, optionen);
  assert.ok(reihe.jobs.includes(name), `nach der Reihe läuft die Zusammenfassung, gelaufen sind: ${reihe.jobs.join(", ")}`);
  const needs = Object.fromEntries([job.needs].flat().map((davor) => [davor, reihe.ergebnisse[davor]]));
  for (const eintrag of artJobs(ablauf)) assert.ok(needs[eintrag.name], `die Zusammenfassung wartet auf ${eintrag.art}`);
  return { ablauf, job, needs };
}

export async function fasseZusammen(was, { ergebnisse = {}, github = "antwortet", ladenScheitert = false, produktion = {}, renderSchluessel = ZUGAENGE.RENDER_API_KEY, grafana, start = VON_HAND(was), ...optionen } = {}) {
  const { ablauf, job, needs } = await fahreReiheBisZurZusammenfassung(start, optionen);
  const ordner = neuerTempOrdner();
  const lage = { ...start, github: { ...start.github, sha: COMMIT, token: LAUF_TOKEN, server_url: "https://github.com", workspace: ordner }, needs, runner: { temp: ordner }, secrets: { ...METRIK_ZUGAENGE, RENDER_API_KEY: renderSchluessel, ...(grafana && { STAGING_METRIK_URL: grafana.adresse }) } };
  const { seite, anfragenDatei, umgebungFuer } = bereiteRunnerVor({ ablauf, lage, ordner, github, produktion, grafana });
  const ausgaben = [];
  const lade = (angaben) => {
    if (!ladenScheitert) legeArtefakteAb({ ergebnisse, angaben, ordner, ergebnisName: nameDerErgebnisdatei(ablauf, lage) });
    return !ladenScheitert;
  };
  const starte = async (schritt) => {
    const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung: umgebungFuer(schritt, job) });
    ausgaben.push(lauf.ausgabe);
    assert.equal(lauf.status, 0, `die Zusammenfassung färbt den Lauf nicht rot: ${lauf.ausgabe}`);
  };
  assert.equal(await fuehreSchritteAus({ job, lage, lade, starte }), GRUEN, "scheitert das Laden der Ergebnisse, färbt das den Lauf nicht rot");
  const anfragen = existsSync(anfragenDatei) ? readFileSync(anfragenDatei, "utf8").trim().split("\n") : [];
  return { ...liesSeite(readFileSync(seite, "utf8")), anfragen, veroeffentlicht: `${readFileSync(seite, "utf8")}\n${ausgaben.join("\n")}` };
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

function liesTabellen(zeilen) {
  const anfaenge = zeilen.flatMap((zeile, stelle) => (zeile.startsWith("|") && !zeilen[stelle - 1]?.startsWith("|") ? [stelle] : []));
  return anfaenge.map((anfang) => {
    const laenge = zeilen.slice(anfang).findIndex((zeile) => !zeile.startsWith("|"));
    const ende = laenge === -1 ? zeilen.length : anfang + laenge;
    const [kopf, , ...inhalt] = zeilen.slice(anfang, ende);
    return { anfang, ende, spalten: zellen(kopf), inhalt };
  });
}

const vergleichtUmgebungen = ({ spalten }) => ["Staging", "Produktion"].every((name) => spalten.includes(name));

function liesUmgebungen(tabelle) {
  assert.ok(tabelle, "über der Tabelle der Arten steht eine Tabelle mit den Spalten „Staging“ und „Produktion“");
  const { spalten, inhalt } = tabelle;
  return Object.fromEntries(Object.entries(ANGABEN).map(([angabe, muster]) => {
    const passende = inhalt.filter((zeile) => muster.test(zellen(zeile)[0]));
    assert.equal(passende.length, 1, `genau eine Zeile nennt ${angabe}, die Tabelle ist: ${inhalt.join("\n")}`);
    const [zeile] = passende;
    const wert = (name) => zellen(zeile)[spalten.indexOf(name)];
    return [angabe, { staging: wert("Staging"), produktion: wert("Produktion"), fett: FETT.test(zeile), wort: WORT_FUER_UNTERSCHIED.test(zeile) }];
  }));
}

const ABGLEICH_TEILE = { anbieter: /Anbieter/, routen: /Route/ };

function fehltFuer(teil, zeile) {
  const [, davor] = /(.*Abgleich.*?)fehlt/.exec(zeile) ?? [];
  if (davor === undefined) return false;
  return ABGLEICH_TEILE[teil].test(davor) || !Object.values(ABGLEICH_TEILE).some((name) => name.test(davor));
}

function liesAbgleich(zeilen, teil) {
  const anfang = zeilen.findIndex((zeile) => /^#+\s.*\bAbgleich\b/.test(zeile));
  assert.notEqual(anfang, -1, `auf der Seite steht ein Abschnitt mit der Überschrift „Abgleich“: ${zeilen.join("\n")}`);
  const [ebene] = /^#+/.exec(zeilen[anfang]);
  const laenge = zeilen.slice(anfang + 1).findIndex((zeile) => /^#+\s/.test(zeile) && !zeile.startsWith(`${ebene}#`) && !zeile.includes("Abgleich"));
  const abschnitt = zeilen.slice(anfang, laenge === -1 ? undefined : anfang + 1 + laenge);
  const tabelle = liesTabellen(abschnitt).find(({ spalten }) => ["Durchschnitt", "p95", ABGLEICH_TEILE[teil]].every((wert) => spalten.some((spalte) => spalte.match(wert))));
  const spalte = (wert, seite) => tabelle.spalten.findIndex((name) => name.includes(wert) && seite.test(name));
  const zeilenDerTabelle = (tabelle?.inhalt ?? []).map((roh) => {
    const werte = zellen(roh);
    const lies = (wert, seite) => werte[spalte(wert, seite)];
    return {
      text: ohneAuszeichnung(roh),
      test: { durchschnitt: lies("Durchschnitt", /Test/), p95: lies("p95", /Test/) },
      produktion: { durchschnitt: lies("Durchschnitt", /Produktion/), p95: lies("p95", /Produktion/) },
    };
  });
  return {
    text: ohneAuszeichnung(abschnitt.join("\n")),
    fehlt: abschnitt.map(ohneAuszeichnung).filter((zeile) => fehltFuer(teil, zeile)),
    zeilen: zeilenDerTabelle,
  };
}

function liesSeite(roh) {
  const zeilen = roh.split("\n");
  const tabellen = liesTabellen(zeilen);
  const tabelle = tabellen.find(({ spalten }) => spalten[0] === "Art");
  assert.ok(tabelle, `auf der Seite steht die Tabelle der Arten, war: ${JSON.stringify(roh)}`);
  const inhalt = tabelle.inhalt.map(zellen);
  for (const zeile of [tabelle.spalten, ...inhalt]) assert.equal(zeile.length, SPALTEN, `jede Zeile hat Art, Urteil, Fehlerquote, verlorene Anrufe, langsamste Route und Link: ${zeile.join(" | ")}`);
  const reihe = inhalt.map(([art, urteil, fehlerquote, verlorene, route, link]) => ({ art: art.match(ART_IM_TEXT)?.[0], urteil: urteil.replace(/^[^\p{L}]+/u, ""), fehlerquote, verlorene, route, link }));
  const umgebungen = tabellen.find((eine) => eine.anfang < tabelle.anfang && vergleichtUmgebungen(eine));
  const inTabelle = (stelle) => [tabelle, umgebungen].some((eine) => eine && stelle >= eine.anfang && stelle < eine.ende);
  const ausserhalb = zeilen.filter((_zeile, stelle) => !inTabelle(stelle)).map(ohneAuszeichnung);
  return {
    text: ohneAuszeichnung(roh),
    abgleich: (teil = "anbieter") => liesAbgleich(zeilen, teil),
    kopf: zeilen.slice(0, tabelle.anfang).join("\n"),
    umgebungen: () => liesUmgebungen(umgebungen),
    ausserhalb,
    verlauf: liesVerlauf(ausserhalb),
    arten: reihe.map(({ art }) => art),
    zeile: (art) => reihe.find((eintrag) => eintrag.art === art),
  };
}
