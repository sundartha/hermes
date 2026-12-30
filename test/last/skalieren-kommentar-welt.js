import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { fahreAblauf, ladeLasttest, VON_HAND } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT } from "../helpers/workflow-ausdruck.js";
import { bereiteRunnerVor, LAUF_TOKEN } from "./lasttest-zusammenfassung-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

export const KOMMENTAR_JOB = "skalieren_kommentar";
const ARTEFAKT = "lasttest-skalieren";

function ladeArtefakt({ name, pattern, path = "." }, { artefakt, ordner }) {
  const gemeint = name === ARTEFAKT || new RegExp(`^${String(pattern).replaceAll("*", ".*")}$`).test(ARTEFAKT);
  assert.ok(gemeint, `der Job lädt das Artefakt ${ARTEFAKT}, verlangt aber ${name ?? pattern}`);
  if (artefakt === undefined) return name === undefined;
  mkdirSync(resolve(ordner, path), { recursive: true });
  for (const [datei, inhalt] of Object.entries(artefakt)) writeFileSync(resolve(ordner, path, datei), inhalt);
  return true;
}

export async function kommentiere({ artefakt, ausgang = "success", github = "antwortet" }) {
  const start = VON_HAND("skalieren");
  const ablauf = ladeLasttest();
  const job = ablauf.jobs[KOMMENTAR_JOB];
  assert.ok(job, `der Ablauf „Lasttest“ hat einen Job ${KOMMENTAR_JOB}`);
  const { jobs, ergebnisse } = await fahreAblauf(start, { ausgaenge: { skalieren: ausgang } });
  assert.ok(jobs.includes(KOMMENTAR_JOB), `der Job läuft, wenn skalieren mit ${ausgang} endet, gelaufen sind: ${jobs.join(", ")}`);
  const ordner = neuerTempOrdner();
  const lage = {
    ...start,
    github: { ...start.github, sha: COMMIT, token: LAUF_TOKEN, server_url: "https://github.com", workspace: ordner },
    needs: Object.fromEntries([job.needs].flat().map((davor) => [davor, ergebnisse[davor]])),
    runner: { temp: ordner },
  };
  const { umgebungFuer } = bereiteRunnerVor({ ablauf, lage, ordner, github, produktion: {} });
  const kommentare = join(ordner, "kommentare");
  let status = GRUEN;
  let ausgabe = "";
  const fuehreAus = async (schritt) => {
    if (schritt.uses?.startsWith("actions/download-artifact@")) return ladeArtefakt(schritt.with, { artefakt, ordner });
    if (schritt.run === undefined) return true;
    const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung: { ...umgebungFuer(schritt, job), TEST_KOMMENTARE_DATEI: kommentare } });
    ausgabe += lauf.ausgabe;
    return lauf.status === 0;
  };
  for (const schritt of job.steps.filter((einer) => einer.if === undefined || laeuft(einer.if, lage))) {
    if (status === ROT) break;
    if (!(await fuehreAus(schritt)) && !schritt["continue-on-error"]) status = ROT;
  }
  const gesendet = existsSync(kommentare) ? readFileSync(kommentare, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile)) : [];
  return { kommentare: gesendet, rot: status === ROT && !job["continue-on-error"], ausgabe };
}
