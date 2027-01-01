import { APPROVERS } from "../github.mjs";
import { Abbruch } from "./ausgabe.mjs";

const HTTP_OK = 200;
const STAGING_LAEUFE = "/actions/workflows/staging.yml/runs";
const STAGING_JOB = "Staging abwarten und prüfen";
const STAGING_PRUEFSCHRITT = "Staging abwarten und prüfen (Proben in tools/deploy-weg/staging.mjs)";
const LAEUFE_JE_SEITE = 100;
const LAEUFE_SEITEN_HOECHSTENS = 5;
export const LAEUFE_HOECHSTENS = LAEUFE_JE_SEITE * LAEUFE_SEITEN_HOECHSTENS;
const LAUF_SEITE = "20";
const GEBAUT = ["success", "failure"];

function alleFreigebend(akteure) {
  return akteure.length > 0 && akteure.every((login) => APPROVERS.includes(login));
}

export function notfallErlaubt(einstellungen, ausgabe) {
  if (!einstellungen.inActions || alleFreigebend(einstellungen.akteure)) return true;
  ausgabe.melde("rot_hand_nutzer");
  return false;
}

function jobsLesen(github, laufId) {
  return github.lesen("/actions/runs/" + laufId + "/jobs?per_page=" + LAUF_SEITE);
}

export async function jobGelaufen(github, laufId) {
  const { status, daten } = await jobsLesen(github, laufId);
  const jobs = Array.isArray(daten?.jobs) ? daten.jobs : [];
  return status === HTTP_OK && jobs.some((job) => job?.name === STAGING_JOB && GEBAUT.includes(job.conclusion));
}

export async function* stagingLaeufeAufMaster(github) {
  for (let seite = 1; seite <= LAEUFE_SEITEN_HOECHSTENS; seite++) {
    const filter = new URLSearchParams({ branch: "master", status: "completed", per_page: String(LAEUFE_JE_SEITE), page: String(seite) });
    const antwort = await github.lesen(STAGING_LAEUFE + "?" + filter.toString());
    yield antwort;
    if (antwort.daten?.workflow_runs?.length !== LAEUFE_JE_SEITE) return;
  }
}

function listeOderAbbruch({ status, daten }, name) {
  if (status !== HTTP_OK) throw new Abbruch("staging_lauf", status);
  if (!Array.isArray(daten?.[name])) throw new Abbruch("staging_lauf");
  return daten[name];
}

export async function stagingLaeufe(github, commit) {
  const filter = new URLSearchParams({ head_sha: commit, status: "completed", per_page: String(LAEUFE_JE_SEITE) });
  const laeufe = listeOderAbbruch(await github.lesen(STAGING_LAEUFE + "?" + filter.toString()), "workflow_runs");
  const mitJobs = [];
  for (const { id } of laeufe) mitJobs.push({ jobs: listeOderAbbruch(await jobsLesen(github, id), "jobs") });
  return mitJobs;
}

function pruefungsErgebnis({ jobs }) {
  const schritte = jobs.find((job) => job?.name === STAGING_JOB)?.steps ?? [];
  return schritte.find((schritt) => schritt?.name === STAGING_PRUEFSCHRITT)?.conclusion;
}

export function stagingUrteil(laeufe) {
  const neuestes = laeufe.map(pruefungsErgebnis).find((ergebnis) => GEBAUT.includes(ergebnis));
  if (neuestes === undefined) return "kein_beweis";
  return neuestes === "success" ? "gruen" : "rot";
}

export async function neuesterGruenerCommit(github) {
  const rot = new Set();
  for await (const antwort of stagingLaeufeAufMaster(github)) {
    for (const { id, head_sha: commit } of listeOderAbbruch(antwort, "workflow_runs")) {
      if (rot.has(commit)) continue;
      const urteil = stagingUrteil([{ jobs: listeOderAbbruch(await jobsLesen(github, id), "jobs") }]);
      if (urteil === "gruen") return commit;
      if (urteil === "rot") rot.add(commit);
    }
  }
  return null;
}
