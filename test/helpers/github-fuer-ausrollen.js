import { once } from "node:events";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { ausrollen } from "../../tools/deploy-weg/ausrollen.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { NACHKONTROLLE_LAUF_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { commitAll, probeDirectory, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";
import { aufLoopback, PROBE_SKRIPT } from "./hermes-fuer-auth-probe.js";
import { renderUndProduktion } from "./render-fuer-ausrollen.js";
import { workflow } from "./workflow-ausdruck.js";

const WERKZEUG = fileURLToPath(new URL("../../tools/deploy-weg.mjs", import.meta.url));
const REPOSITORY = "o/r";
const STAGING_LAEUFE = "/actions/workflows/staging.yml/runs";
const JOBS = /^\/actions\/runs\/(\d+)\/jobs$/;
const VERGLEICH = /^\/compare\/(.+)\.\.\.(.+)$/;
const STAGING_JOB = workflow("staging.yml").jobs.staging;
const PRUEFSCHRITT = STAGING_JOB.steps.find((schritt) => schritt.id === "pruefung").name;
const ENTSCHEIDEN = { name: "Staging entscheiden", status: "completed", conclusion: "success", steps: [] };

function stagingJob(conclusion, steps) {
  return [ENTSCHEIDEN, { name: STAGING_JOB.name, status: conclusion === null ? "in_progress" : "completed", conclusion, steps }];
}

function mitPruefschritt(job, pruefung) {
  return stagingJob(job, [
    { name: "Checkout", status: "completed", conclusion: "success", number: 2 },
    { name: PRUEFSCHRITT, status: pruefung === null ? "in_progress" : "completed", conclusion: pruefung, number: 6 },
  ]);
}

export const JOBS_EINES_LAUFS = Object.freeze({
  gruen: mitPruefschritt("success", "success"),
  rot: mitPruefschritt("failure", "failure"),
  alarmprobe: mitPruefschritt("success", "skipped"),
  abgebrochen: mitPruefschritt("cancelled", "cancelled"),
  laufend: mitPruefschritt(null, null),
  uebersprungen: stagingJob("skipped", []),
});

function git(ordner, ...argumente) {
  const lauf = runIn(ordner, "git", argumente);
  if (lauf.status !== 0) throw new Error(`git ${argumente.join(" ")}: ${lauf.stderr}`);
  return lauf.stdout.trim();
}

export function repositoryAufGithub(t, dateien = { "LIESMICH.md": "Hermes\n" }) {
  const ordner = probeRepository(t, { "scripts/probe-auth.sh": readFileSync(PROBE_SKRIPT, "utf8"), ...dateien });
  git(ordner, "branch", "-M", "master");
  let nummer = 0;
  return {
    ordner,
    stand: () => git(ordner, "rev-parse", "HEAD"),
    wechsle: (zweig) => git(ordner, "checkout", "-q", zweig),
    neuerZweig: (name, ab) => git(ordner, "checkout", "-q", "-b", name, ab),
    commit(geaendert = {}) {
      nummer += 1;
      writeFiles(ordner, { "stand.txt": `${nummer}\n`, ...geaendert });
      commitAll(ordner, `Stand ${nummer}`);
      return git(ordner, "rev-parse", "HEAD");
    },
  };
}

export function checkoutVonMaster(t, github) {
  const ordner = probeDirectory(t, {});
  git(ordner, "clone", "-q", "--single-branch", "--branch", "master", github.ordner, ".");
  return ordner;
}

function vergleichen(ordner, [basis, kopf]) {
  if ([basis, kopf].some((stand) => runIn(ordner, "git", ["rev-parse", "--verify", "-q", `${stand}^{commit}`]).status !== 0)) {
    return [404, { message: "Not Found" }];
  }
  const [hinten, vorn] = git(ordner, "rev-list", "--left-right", "--count", `${basis}...${kopf}`).split("\t").map(Number);
  const status = { "false,false": "identical", "false,true": "ahead", "true,false": "behind", "true,true": "diverged" }[`${hinten > 0},${vorn > 0}`];
  return [200, { status, ahead_by: vorn, behind_by: hinten, merge_base_commit: { sha: git(ordner, "merge-base", basis, kopf) } }];
}

function laeufeListen(laeufe, filter) {
  const passend = laeufe
    .map(({ commit, art, zweig = "master" }, nummer) => ({ id: nummer + 1, head_sha: commit, head_branch: zweig, status: art === "laufend" ? "in_progress" : "completed" }))
    .filter((lauf) => (filter.get("head_sha") ?? lauf.head_sha) === lauf.head_sha && (filter.get("status") ?? lauf.status) === lauf.status)
    .filter((lauf) => (filter.get("branch") ?? lauf.head_branch) === lauf.head_branch);
  const je = Number(filter.get("per_page") ?? "30");
  const ab = (Number(filter.get("page") ?? "1") - 1) * je;
  return [200, { total_count: passend.length, workflow_runs: passend.slice(ab, ab + je) }];
}

function githubAntwort({ ordner, laeufe }, { pathname, searchParams }) {
  const pfad = pathname.replace(`/repos/${REPOSITORY}`, "");
  if (pfad === STAGING_LAEUFE) return laeufeListen(laeufe, searchParams);
  const [, lauf] = JOBS.exec(pfad) ?? [];
  if (lauf !== undefined) return [200, { jobs: JOBS_EINES_LAUFS[laeufe[Number(lauf) - 1].art] }];
  const vergleich = VERGLEICH.exec(pfad);
  return vergleich === null ? [404, { message: "Not Found" }] : vergleichen(ordner, vergleich.slice(1));
}

function jsonServer(t, antworten) {
  return aufLoopback(t, (anfrage, antwort) => {
    const [status, koerper] = antworten(new URL(anfrage.url, "http://127.0.0.1"));
    antwort.writeHead(status, { "content-type": "application/json" });
    antwort.end(JSON.stringify(koerper));
  });
}

async function ausrollenWelt(t, { github, laeufe, checkout, zusatz = {}, githubGestoert, ...produktion }) {
  const render = await renderUndProduktion(t, produktion);
  const umgebung = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: NACHKONTROLLE_LAUF_TOKEN,
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_API_URL: await jsonServer(t, (adresse) =>
      githubGestoert?.test(adresse.pathname) ? [500, { message: "Server Error" }] : githubAntwort({ ordner: github.ordner, laeufe }, adresse),
    ),
    GITHUB_WORKSPACE: checkout ?? checkoutVonMaster(t, github),
    ...render.umgebung,
    ...zusatz,
  };
  return { umgebung, render };
}

export async function ausrollenStarten(t, { commit, startordner, ...welt }) {
  const { umgebung, render } = await ausrollenWelt(t, { laeufe: [{ commit, art: "gruen" }], ...welt });
  const lauf = spawn(process.execPath, [WERKZEUG, "ausrollen", "--commit", commit], { env: umgebung, cwd: startordner });
  let protokoll = "";
  for (const strom of [lauf.stdout, lauf.stderr]) {
    strom.on("data", (stueck) => {
      protokoll += stueck;
    });
  }
  const [exit] = await once(lauf, "close");
  return { exit, protokoll, auftraege: render.auftraege };
}

export function testuhr(beginnMs = Date.parse("2027-01-01T12:00:00Z")) {
  let jetzt = beginnMs;
  return {
    jetzt: () => jetzt,
    warten: async (ms) => {
      jetzt += ms;
    },
  };
}

export function ausgabenLesen(datei) {
  const zeilen = readFileSync(datei, "utf8").split("\n").filter(Boolean);
  return Object.fromEntries(zeilen.map((zeile) => [zeile.slice(0, zeile.indexOf("=")), zeile.slice(zeile.indexOf("=") + 1)]));
}

export async function ausrollenMitTestuhr(t, { commit, uhr = testuhr(), ...welt }) {
  const { umgebung, render } = await ausrollenWelt(t, { laeufe: [{ commit, art: "gruen" }], uhr, ...welt });
  const zeilen = [];
  const ausgabe = ausgabeAnlegen((zeile) => zeilen.push(zeile));
  const gruen = await ausrollen({ einstellungen: einstellungenLesen("ausrollen", umgebung, ausgabe), commit, ausgabe, uhr });
  return { gruen, protokoll: zeilen.join("\n"), auftraege: render.auftraege, verlauf: render.verlauf, proben: render.proben, stand: render.stand() };
}
