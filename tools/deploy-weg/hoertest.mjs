import { appendFileSync } from "node:fs";

import { AUTOMATION_LOGIN } from "../github.mjs";
import { Abbruch, zeileBauen } from "./ausgabe.mjs";
import { anbieterStoerungen, anfrage, githubZugang } from "./netz.mjs";
import { absichtlichRotMelden, fruehwarnungOk } from "./staging.mjs";
import { ECHTE_UHR } from "./takt.mjs";

const NACHTLAUF_TITEL = "Staging-Nachtlauf rot";
const STAGINGLAUF_TITEL = "Staging-Deploy rot";
const NACHTLAUF_MELDUNGEN = Object.freeze({
  ersetzt: "nachtlauf_ersetzt",
  angelegt: "nachtlauf_angelegt",
});
const STAGINGLAUF_MELDUNGEN = Object.freeze({
  ersetzt: "staginglauf_ersetzt",
  angelegt: "staginglauf_angelegt",
});
const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_NICHT_OK_AB = 300;
const SEITE = 100;
const HEARTBEAT_FRIST_MS = 5000;

function nachtlaufText({ commit, laufUrl }) {
  return [
    "Die Prüfung gegen Staging ist im Nachtlauf rot geworden (Commit " + commit + ").",
    "Lauf: " + laufUrl,
    "",
    "Das ist kein Hörtest und keine Freigabe für Live. Die Ursache steht im Lauf.",
    "",
  ].join("\n");
}

function staginglaufText({ commit, laufUrl }) {
  return [
    "Die Prüfung gegen Staging ist nach dem Merge rot geworden (Commit " + commit + ").",
    "Lauf: " + laufUrl,
    "",
    "Das ist kein Hörtest und keine Freigabe für Live. Die Ursache steht im Lauf.",
    "",
  ].join("\n");
}

function eigenesIssue(eintrag, titel) {
  return (
    eintrag?.title === titel &&
    eintrag.user?.login === AUTOMATION_LOGIN &&
    eintrag.pull_request === undefined &&
    Number.isInteger(eintrag.number)
  );
}

async function offeneIssues(github, seite) {
  const filter = new URLSearchParams({
    state: "open",
    creator: AUTOMATION_LOGIN,
    per_page: String(SEITE),
    page: String(seite),
  });
  const { status, daten } = await github.lesen("/issues?" + filter.toString());
  if (status !== HTTP_OK || !Array.isArray(daten)) throw new Abbruch("issue_suche", status);
  return daten;
}

async function vorhandenesIssue(github, titel) {
  const eigene = [];
  for (let seite = 1; ; seite += 1) {
    const issues = await offeneIssues(github, seite);
    eigene.push(...issues.filter((eintrag) => eigenesIssue(eintrag, titel)));
    if (issues.length < SEITE) break;
  }
  eigene.sort((links, rechts) => links.number - rechts.number);
  return eigene[0] ?? null;
}

async function issueSchreiben({ einstellungen, titel, body, meldungen, ausgabe }) {
  const github = githubZugang(einstellungen);
  const vorhanden = await vorhandenesIssue(github, titel);
  if (vorhanden !== null) {
    const pfad = "/issues/" + vorhanden.number;
    const { status } = await github.senden({ methode: "PATCH", pfad, koerper: { body } });
    if (status !== HTTP_OK) throw new Abbruch("issue_schreiben", status);
    ausgabe.melde(meldungen.ersetzt, { nummer: vorhanden.number });
    return vorhanden;
  }
  const { status, daten } = await github.senden({
    methode: "POST",
    pfad: "/issues",
    koerper: { title: titel, body },
  });
  if (status !== HTTP_ANGELEGT || !Number.isInteger(daten?.number)) {
    throw new Abbruch("issue_schreiben", status);
  }
  ausgabe.melde(meldungen.angelegt, { nummer: daten.number });
  return null;
}

const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const ENTPRELLEN_MINUTEN = 60;
const VORFALL_ENTPRELLEN_MS = ENTPRELLEN_MINUTEN * SEKUNDEN_JE_MINUTE * MS_JE_SEKUNDE;

function vorfallText({ titel, commit, laufUrl, gestoert }) {
  return [
    titel + " (Commit " + commit + ").",
    "Umgebung: Staging.",
    ...gestoert.map((name) => "Anbieter meldet gerade Störung: " + name),
    "Lauf: " + laufUrl,
    "Erster Schritt: Ursache im Lauf lesen",
  ].join("\n");
}

function frischGemeldet(vorher, jetzt) {
  const geaendert = Date.parse(vorher?.updated_at ?? "");
  return Number.isFinite(geaendert) && jetzt - geaendert < VORFALL_ENTPRELLEN_MS;
}

async function vorfallSenden({ adresse, koerper, vorsilbe, gesendet = vorsilbe + "_gesendet", ausgabe }) {
  const { status } = await anfrage(adresse, { methode: "POST", koerper });
  if (status < HTTP_OK || status >= HTTP_NICHT_OK_AB) {
    ausgabe.melde(vorsilbe + "_nicht_zugestellt", { http: status });
    return false;
  }
  ausgabe.melde(gesendet);
  return true;
}

async function vorfallMelden({ einstellungen, vorfall, vorher, ausgabe }) {
  const wege = [
    { vorsilbe: "slack", adresse: einstellungen.slackUrl },
    { vorsilbe: "vorfall", adresse: einstellungen.vorfallUrl },
  ];
  const aktiv = wege.filter((weg) => weg.adresse !== null);
  for (const weg of wege) if (weg.adresse === null) ausgabe.melde(weg.vorsilbe + "_uebersprungen");
  const entprellt = frischGemeldet(vorher, Date.now());
  const gestoert = entprellt || aktiv.length === 0 ? [] : await anbieterStoerungen(einstellungen.anbieterStatus);
  const text = vorfallText({ ...vorfall, laufUrl: laufAdresse(einstellungen), gestoert });
  for (const weg of aktiv) {
    if (entprellt) {
      ausgabe.melde(weg.vorsilbe + "_entprellt");
      continue;
    }
    const koerper = weg.vorsilbe === "slack" ? { text } : { incident: { id: vorfall.id, status: "alert" }, text };
    await vorfallSenden({ adresse: weg.adresse, koerper, vorsilbe: weg.vorsilbe, ausgabe });
  }
}

export async function slackSenden({ einstellungen, text, gesendet, ausgabe }) {
  if (einstellungen.slackUrl === null) {
    ausgabe.melde("slack_uebersprungen");
    return false;
  }
  return vorfallSenden({ adresse: einstellungen.slackUrl, koerper: { text }, vorsilbe: "slack", gesendet, ausgabe });
}

export async function alarmprobe({ einstellungen, ausgabe }) {
  const text =
    "Probe, kein echter Fehler (Alarmweg-Probe, Lauf " + laufAdresse(einstellungen) + ")";
  return slackSenden({ einstellungen, text, ausgabe });
}

export async function heartbeatMelden({ einstellungen, ausgabe }) {
  const adresse = einstellungen.heartbeatNachtlaufUrl;
  if (adresse === null) {
    ausgabe.melde("heartbeat_uebersprungen");
    return true;
  }
  const { status } = await anfrage(adresse, { fristMs: HEARTBEAT_FRIST_MS });
  if (status < HTTP_OK || status >= HTTP_NICHT_OK_AB) {
    ausgabe.melde("heartbeat_nicht_zugestellt", { http: status });
    return true;
  }
  ausgabe.melde("heartbeat_gemeldet");
  return true;
}

export function laufAdresse({ serverUrl, repository, runId }) {
  return [serverUrl, repository, "actions/runs", runId].join("/");
}

const ANLAESSE = Object.freeze({
  nachtlauf: {
    titel: NACHTLAUF_TITEL,
    meldungen: NACHTLAUF_MELDUNGEN,
    text: nachtlaufText,
    vorfallId: "nachtlauf-staging",
  },
  staginglauf: {
    titel: STAGINGLAUF_TITEL,
    meldungen: STAGINGLAUF_MELDUNGEN,
    text: staginglaufText,
    vorfallId: "deploy-staging",
  },
});

export async function hoertestIssueAnlegenOderErsetzen({
  einstellungen,
  anlass,
  commit,
  teile,
  ausgabe,
}) {
  const { titel, meldungen, text, vorfallId } = ANLAESSE[anlass];
  const body = text({ commit, teile, laufUrl: laufAdresse(einstellungen) });
  const vorher = await issueSchreiben({ einstellungen, titel, body, meldungen, ausgabe });
  if (vorfallId === undefined) return;
  const vorfall = { id: vorfallId, titel, commit };
  await vorfallMelden({ einstellungen, vorfall, vorher, ausgabe });
}

const MONATSERSTER = 1;
const STUMM = Object.freeze({ melde: () => undefined });
const UEBER_SCHWELLE = Object.freeze({ webhooksAbgewiesen: 1, anrufeUeberHoechstdauer: 1 });

const SCHICHTEN = Object.freeze([
  {
    id: "1",
    name: "Staging-Smoke",
    rotErzeugen: () =>
      absichtlichRotMelden({ einstellungen: { absichtlichRot: true }, ausgabe: STUMM }),
  },
  {
    id: "2a",
    name: "Stille-Waechter",
    rotErzeugen: () =>
      !fruehwarnungOk({ stand: UEBER_SCHWELLE, basis: 0, eigene: 0, ausgabe: STUMM }),
  },
]);

function zugestellt(status) {
  return status >= HTTP_OK && status < HTTP_NICHT_OK_AB;
}

function zeitMelden({ einstellungen, ausgabe, schicht, ms }) {
  ausgabe.melde("pruefung_zeit", { schicht: schicht.id, ms });
  if (einstellungen.schrittZusammenfassung === null) return;
  const zeile = zeileBauen("pruefung_zeit", { schicht: schicht.id, ms });
  appendFileSync(einstellungen.schrittZusammenfassung, zeile + "\n");
}

async function schichtPruefen({ einstellungen, ausgabe, uhr, schicht }) {
  const start = uhr.jetzt();
  if (!schicht.rotErzeugen()) {
    ausgabe.melde("pruefung_defekt", { schicht: schicht.id });
    return false;
  }
  const text =
    "Probe, kein echter Fehler (Prüfung der Prüfung, Schicht " +
    schicht.id +
    " " +
    schicht.name +
    ", Lauf " +
    laufAdresse(einstellungen) +
    ")";
  const { status } = await anfrage(einstellungen.slackUrl, { methode: "POST", koerper: { text } });
  const ende = uhr.jetzt();
  if (!zugestellt(status)) {
    ausgabe.melde("pruefung_nicht_zugestellt", { schicht: schicht.id, http: status });
    return false;
  }
  zeitMelden({ einstellungen, ausgabe, schicht, ms: ende - start });
  return true;
}

export async function monatspruefung({
  einstellungen,
  ausgabe,
  uhr = ECHTE_UHR,
  schichten = SCHICHTEN,
}) {
  if (new Date(uhr.jetzt()).getUTCDate() !== MONATSERSTER) {
    ausgabe.melde("pruefung_uebersprungen");
    return true;
  }
  if (einstellungen.slackUrl === null) {
    ausgabe.melde("pruefung_ohne_slack");
    return false;
  }
  const ergebnisse = [];
  for (const schicht of schichten) {
    ergebnisse.push(await schichtPruefen({ einstellungen, ausgabe, uhr, schicht }));
  }
  return ergebnisse.every(Boolean);
}
