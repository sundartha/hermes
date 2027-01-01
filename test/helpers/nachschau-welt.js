import assert from "node:assert/strict";
import { join } from "node:path";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { probeDirectory } from "../gemeinsam/umgebung.mjs";
import { DIENSTE, routenReihen } from "../last/grafana-welt.js";
import { ZUGAENGE } from "../last/staging-zugaenge.js";
import { ausgabenLesen, ausrollenMitTestuhr, repositoryAufGithub, testuhr } from "./github-fuer-ausrollen.js";
import { runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "./workflow-ausdruck.js";

const GITHUB = Object.freeze({ event_name: "workflow_dispatch", ref: "refs/heads/master", server_url: "https://github.com", repository: "o/r", run_id: "78" });
const VOM_RUNNER = Object.freeze({ GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "78" });
const MASKE = "::add-mask::";

export const um = (uhrzeit, tag = "2027-01-15") => Date.parse(`${tag}T${uhrzeit}Z`);
export const AUFTRAG_AN_RENDER = um("04:00:20");
export const BEGINN_DER_NACHSCHAU = um("04:10:20");
const ALTE_VERSION_SEIT = um("04:00:00", "2027-01-13");
const ALTE_VERSION_BIS = um("04:03:00");
const NEUE_VERSION_SEIT = um("04:02:20");
const NEUE_VERSION_BIS = um("07:00:00");

export function nachschauImAblauf() {
  const { jobs } = workflow("ausrollen.yml");
  const gefunden = Object.values(jobs).flatMap((job) => job.steps.filter(({ run }) => /deploy-weg\.mjs ausrollen-nachschau\b/.test(run ?? "")).map((schritt) => ({ job, schritt })));
  assert.equal(gefunden.length, 1, "Anzahl der Schritte im Ablauf ausrollen, die nach dem Ausrollen auf die Messwerte schauen");
  return gefunden[0];
}

export function ausgabenDesJobs(ausgaben) {
  const { ausrollen } = workflow("ausrollen.yml").jobs;
  const { id } = ausrollen.steps.find(({ run }) => /deploy-weg\.mjs ausrollen\s/.test(run ?? ""));
  const kontext = { steps: { [id]: { outputs: ausgaben } } };
  return Object.fromEntries(Object.entries(ausrollen.outputs ?? {}).map(([name, ausdruck]) => [name, textMitAusdruecken(ausdruck, kontext)]));
}

export async function echtAusgerollt(t) {
  const github = repositoryAufGithub(t);
  const alt = github.stand();
  const neu = github.commit();
  const datei = join(probeDirectory(t, { ausgaben: "" }), "ausgaben");
  const { gruen, protokoll } = await ausrollenMitTestuhr(t, { github, live: alt, commit: neu, uhr: testuhr(AUFTRAG_AN_RENDER), auftrag: { fertigNachMinuten: 2 }, website: { fertigNachMinuten: 5 }, zusatz: { GITHUB_OUTPUT: datei } });
  assert.equal(gruen, true, protokoll);
  return { alt, neu, ausgaben: ausgabenDesJobs(ausgabenLesen(datei)) };
}

export function umgebungDerNachschau({ ausgaben, slack = "", metrik, token = ZUGAENGE.STAGING_METRIK_TOKEN }) {
  const { job, schritt } = nachschauImAblauf();
  const secrets = { SLACK_ALERT_URL: slack, STAGING_METRIK_URL: metrik, STAGING_METRIK_TOKEN: token };
  const kontext = { github: GITHUB, needs: { ausrollen: { result: "success", outputs: ausgaben } }, secrets };
  return runnerUmgebung({ ...VOM_RUNNER, ...umgebungVon(job, kontext), ...umgebungVon(schritt, kontext) });
}

export function alteVersion(version, angaben = {}) {
  return routenReihen({ dienst: DIENSTE.produktion, instanz: "alt", version, aufruf: "GET /healthz", aufrufe: [{ umMs: ALTE_VERSION_SEIT, anzahl: 1, ms: 5 }], lebtBisMs: ALTE_VERSION_BIS, ...angaben });
}

export function neueVersion(version, angaben = {}) {
  return routenReihen({ dienst: DIENSTE.produktion, instanz: "neu", version, aufruf: "GET /healthz", aufrufe: [{ umMs: NEUE_VERSION_SEIT, anzahl: 1, ms: 5 }], lebtBisMs: NEUE_VERSION_BIS, ...angaben });
}

export const serverfehler = (aufruf, umMs, anzahl = 1) => ({ aufruf, statusklasse: "5xx", aufrufe: [{ umMs, anzahl, ms: 5 }] });

export function protokollFuehren() {
  const zeilen = [];
  return {
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
    lesbar: () => zeilen.filter((zeile) => !zeile.startsWith(MASKE)).join("\n"),
    unkenntlichGemacht: () => zeilen.filter((zeile) => zeile.startsWith(MASKE)).map((zeile) => zeile.slice(MASKE.length)),
  };
}
