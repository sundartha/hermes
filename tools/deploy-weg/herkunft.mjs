import { APPROVERS } from "../github.mjs";

const HTTP_OK = 200;
const STAGING_JOB = "Staging abwarten und prüfen";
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

export async function jobGelaufen(github, laufId) {
  const { status, daten } = await github.lesen("/actions/runs/" + laufId + "/jobs?per_page=" + LAUF_SEITE);
  const jobs = Array.isArray(daten?.jobs) ? daten.jobs : [];
  return status === HTTP_OK && jobs.some((job) => job?.name === STAGING_JOB && GEBAUT.includes(job.conclusion));
}
