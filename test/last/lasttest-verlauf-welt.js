import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fristImKindUmgebung } from "../gemeinsam/frist-im-kind.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung } from "../helpers/workflow-ausdruck.js";
import { ohneAuszeichnung, zellen } from "./lasttest-zusammenfassung-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const VORSPANN = new URL("./github-artefakte-vorspann.mjs", import.meta.url).href;
const GH = fileURLToPath(new URL("./gh-attrappe.mjs", import.meta.url));
const AUSFUEHRBAR = 0o755;
const LAUF_TOKEN = "lauf-token-nur-im-test";
const DIESER_LAUF = 4711;
const HERMES = 1000;
const FORK = 2000;
const HEX = 16;
const FRIST_DES_VERLAUFS_MS = 120_000;
const SPALTEN = {
  letzter: /letzter Lauf/i,
  durchschnitt: /Durchschnitt der letzten/i,
  spanne: /Spanne/i,
  dieser: /dieser Lauf/i,
  unterschied: /Unterschied/i,
  urteil: /Urteil/i,
};

export const ROUTE = "route_anruf_status";
export const UNGUELTIG = "Ersatz ausgelastet: CPU 97 %";
export const commitVon = (stelle) => (stelle + 1).toString(HEX).padStart(2, "0").repeat(COMMIT.length / 2);

export function gemessen(istMs, { gruende = [], ...felder } = {}) {
  const ergebnis = { gueltig: true, fehlerquoteProzent: 0.25, verloreneAnrufe: 0, abgelehnt: 0, wartezeitSekunden: 1, routen: [{ name: ROUTE, budgetMs: 500, mittelMs: 80, istMs }], ...felder };
  return { ergebnis, urteil: { gruen: gruende.length === 0, gruende } };
}

const UNBEACHTET = { durchschnitt: 7, hoechst: 9 };
const nichtGemessen = { nichtGemessen: "render_nicht_erreichbar" };
const alsHoechstwert = (hoechst) => (hoechst === undefined ? nichtGemessen : { hoechst });
const cpu = (prozent) => (prozent === undefined ? nichtGemessen : { ...UNBEACHTET, einheit: "cpu", durchschnittProzent: prozent, hoechstProzent: 98 });
const speicher = (prozent) => (prozent === undefined ? nichtGemessen : { ...UNBEACHTET, einheit: "bytes", durchschnittProzent: 3, hoechstProzent: prozent });

export function mitRessourcen({ serverCpu, serverSpeicher, datenbankCpu, datenbankSpeicher, wartend, ereignisschleife }) {
  const server = { cpu: cpu(serverCpu), speicher: speicher(serverSpeicher), dbPoolWartend: alsHoechstwert(wartend), eventloopP99Ms: alsHoechstwert(ereignisschleife) };
  return gemessen(150, { ressourcen: { server, datenbank: { cpu: cpu(datenbankCpu), speicher: speicher(datenbankSpeicher) } } });
}

export const ungueltig = (istMs, felder) => gemessen(istMs, { gueltig: false, grund: UNGUELTIG, ...felder });
export const abbruch = (text) => ({ abbruch: text });

export const frueher = (inhalt, angaben = {}) => ({ inhalt, ...angaben });
export const ausDiesemLauf = (inhalt) => frueher(inhalt, { laufId: DIESER_LAUF });
export const abgelaufen = (inhalt) => frueher(inhalt, { expired: true });
export const ausEinemFork = (inhalt) => frueher(inhalt, { herkunft: FORK });

function dateienDesLaufs({ art, commit }, { kurve, ...inhalt }) {
  return { "ergebnis.json": JSON.stringify({ art, commit, ...inhalt }), ...(kurve === undefined ? {} : { "kapazitaetskurve.json": kurve }) };
}

function alsArtefakt({ inhalt, dateien, download, laufId, expired = false, herkunft = HERMES }, stelle, art) {
  const commit = commitVon(stelle);
  return {
    artefakt: {
      id: stelle,
      name: `lasttest-${art}`,
      expired,
      created_at: new Date(Date.UTC(2026, 11, 1 + stelle)).toISOString(),
      workflow_run: { id: laufId ?? 100 + ((stelle * 37) % 100), repository_id: HERMES, head_repository_id: herkunft, head_branch: "master", head_sha: commit },
    },
    dateien: dateien ?? dateienDesLaufs({ art, commit }, inhalt),
    download,
  };
}

function wieGithubSieNennt(artefakte) {
  const jedesZweite = (rest) => artefakte.filter((_, stelle) => stelle % 2 === rest);
  return [...jedesZweite(1), ...jedesZweite(0)];
}

function legeProgrammeAn(ordner, { skriptStuerztAb }) {
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  const node = skriptStuerztAb ? "exit 1" : `skript="$1"\nshift\nexec '${process.execPath}' --import '${VORSPANN}' "${WURZEL}/$skript" "$@"`;
  writeFileSync(join(programme, "node"), `#!/bin/sh\n${node}\n`, { mode: AUSFUEHRBAR });
  writeFileSync(join(programme, "gh"), `#!/bin/sh\nexec '${process.execPath}' '${GH}' "$@"\n`, { mode: AUSFUEHRBAR });
  return programme;
}

function legeErgebnisDiesesLaufsAb({ ordner, datei, art, dieser }) {
  if (dieser === undefined) return;
  const ziel = dirname(join(ordner, datei));
  mkdirSync(ziel, { recursive: true });
  for (const [name, inhalt] of Object.entries(dateienDesLaufs({ art, commit: COMMIT }, dieser))) writeFileSync(join(ziel, name), inhalt);
}

function bereiteRunnerVor({ ordner, artefakte, github, fristLaeuftBeimHaengenAb, skriptStuerztAb }) {
  const artefakteDatei = join(ordner, "artefakte.json");
  writeFileSync(artefakteDatei, JSON.stringify(wieGithubSieNennt(artefakte)));
  const seite = join(ordner, "seite.md");
  writeFileSync(seite, "");
  const vomRunner = {
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: String(DIESER_LAUF),
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_SHA: COMMIT,
    GITHUB_STEP_SUMMARY: seite,
    RUNNER_TEMP: ordner,
  };
  const vomTest = {
    PATH: `${legeProgrammeAn(ordner, { skriptStuerztAb })}${delimiter}${process.env.PATH}`,
    TEST_ARTEFAKTE_DATEI: artefakteDatei,
    TEST_GITHUB: github,
    TEST_LAUF_TOKEN: LAUF_TOKEN,
    ...(fristLaeuftBeimHaengenAb ? fristImKindUmgebung(FRIST_DES_VERLAUFS_MS) : {}),
  };
  return { seite, umgebungFuer: (ausDemAblauf) => runnerUmgebung({ ...vomRunner, ...ausDemAblauf, ...vomTest }) };
}

function jobFuer(ablauf, art) {
  const eintrag = artJobs(ablauf).find((kandidat) => kandidat.art === art);
  assert.ok(eintrag, `der Ablauf „Lasttest“ hat einen Job für ${art}`);
  return eintrag.job;
}

const laedtHoch = ({ uses }) => uses?.startsWith("actions/upload-artifact@");

function dateienImOrdner(ordner) {
  if (!existsSync(ordner)) return {};
  return Object.fromEntries(readdirSync(ordner).map((name) => [name, readFileSync(join(ordner, name), "utf8")]));
}

async function fuehreSchritteAus(schritte, { ordner, umgebungFuer }) {
  const enden = [];
  let hochgeladen = {};
  for (const schritt of schritte) {
    if (laedtHoch(schritt)) {
      hochgeladen = dateienImOrdner(join(ordner, schritt.with.path));
      continue;
    }
    const { status, ausgabe } = await bashSchritt(schritt, { cwd: ordner, umgebung: umgebungFuer(schritt) });
    enden.push({ status, ausgabe, faerbtRot: status !== 0 && !schritt["continue-on-error"] });
  }
  return { enden, hochgeladen };
}

export async function zeigeVerlauf({ art = "last", vorher = [], andereArten = {}, dieser, lastlauf = GRUEN, github = "antwortet", fristLaeuftBeimHaengenAb = false, skriptStuerztAb = false }) {
  const ablauf = ladeLasttest();
  const job = jobFuer(ablauf, art);
  const ordner = neuerTempOrdner();
  const start = VON_HAND("voll");
  const lage = { ...start, github: { ...start.github, sha: COMMIT, token: LAUF_TOKEN, server_url: "https://github.com", workspace: ordner }, runner: { temp: ordner } };
  const messung = lastlaufSchritt(job);
  const datei = umgebungImSchritt({ ablauf, job, schritt: messung }, lage).ERGEBNIS_DATEI;
  legeErgebnisDiesesLaufsAb({ ordner, datei, art, dieser });
  const artefakte = Object.entries({ ...andereArten, [art]: vorher }).flatMap(([name, laeufe]) => laeufe.map((lauf, stelle) => alsArtefakt(lauf, stelle, name)));
  const { seite, umgebungFuer } = bereiteRunnerVor({ ordner, artefakte, github, fristLaeuftBeimHaengenAb, skriptStuerztAb });

  const danach = job.steps.slice(job.steps.indexOf(messung) + 1).filter((schritt) => (schritt.run || laedtHoch(schritt)) && laeuft(schritt.if, lage, lastlauf));
  assert.ok(danach.some(({ run }) => run), `nach dem Lastlauf ${art} läuft ein Schritt, der den Verlauf auf die Seite des Jobs schreibt`);
  const { enden, hochgeladen } = await fuehreSchritteAus(danach, { ordner, umgebungFuer: (schritt) => umgebungFuer(umgebungImSchritt({ ablauf, job, schritt }, lage)) });
  const ausgabe = enden.map((ende) => ende.ausgabe).join("");
  if (!skriptStuerztAb) assert.deepEqual(enden.map(({ status }) => status), enden.map(() => 0), `der Verlauf endet immer mit 0: ${ausgabe}`);
  return { ...liesSeite(readFileSync(seite, "utf8")), ausgabe, hochgeladen, faerbtRot: enden.some((ende) => ende.faerbtRot) };
}

export const nachRotemLastlauf = (angaben) => zeigeVerlauf({ ...angaben, lastlauf: ROT });

function liesSeite(roh) {
  const tabellenzeilen = roh.split("\n").filter((zeile) => zeile.startsWith("|")).map(zellen);
  const zeile = (name, vorsatz = "") => {
    const stelle = tabellenzeilen.findIndex(([erste]) => erste === name);
    assert.notEqual(stelle, -1, `auf der Seite steht eine Tabellenzeile „${name}“: ${JSON.stringify(roh)}`);
    const kopf = tabellenzeilen.slice(0, stelle).findLast((_, nummer) => tabellenzeilen[nummer + 1].every((zelle) => /^:?-+:?$/.test(zelle)));
    return Object.fromEntries(Object.entries(SPALTEN).map(([feld, muster]) => {
      const spalte = kopf.findIndex((text) => text.startsWith(vorsatz) && muster.test(text.slice(vorsatz.length)));
      assert.notEqual(spalte, -1, `die Tabelle hat eine Spalte ${vorsatz} ${muster}: ${kopf.join(" | ")}`);
      return [feld, tabellenzeilen[stelle][spalte]];
    }));
  };
  return {
    roh,
    text: ohneAuszeichnung(roh),
    ohneAdressen: ohneAuszeichnung(roh.replace(/https?:\/\/[^\s)]+/g, "")),
    vergleich: /https:\/\/github\.com\/sundartha\/hermes\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)/.exec(roh)?.slice(1),
    p95: (route) => zeile(route, "p95"),
    kennzahl: (name) => zeile(name),
    zeilenZu: (muster) => tabellenzeilen.map(([erste]) => erste).filter((name) => muster.test(name)).map((name) => zeile(name)),
  };
}
