import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const KONTEXT_NAMEN = ["github", "inputs", "needs", "steps", "matrix", "strategy", "runner", "env", "secrets", "vars"];
const STATUSFUNKTION = /\b(?:always|success|failure|cancelled)\(\)/;
const PR_NUMMER = 7;
const KOPF = "kopf";
const REPO_IM_EREIGNIS = { default_branch: "master" };

export const GRUEN = { always: () => true, success: () => true, failure: () => false, cancelled: () => false };
export const ROT = { always: () => true, success: () => false, failure: () => true, cancelled: () => false };
export const ABGEBROCHEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => true };

export const AUFRUF_EINGABEN = {
  hermes_ref: "master",
  testdateien: "maschine/**/*.test.mjs erweiterung/test/*.test.js",
  test_befehl: "node --test --test-concurrency=4",
  teile: 8,
  ci_datei: "ci.yml",
};

function geschlossenerPr(merged) {
  return {
    event_name: "pull_request",
    sha: KOPF,
    run_attempt: "1",
    repository: "sundartha/hermes",
    event: { repository: REPO_IM_EREIGNIS, action: "closed", pull_request: { number: PR_NUMMER, title: "Titel", merged, merge_commit_sha: "gemergt", head: { sha: KOPF }, base: { sha: "basis", ref: "master" } } },
  };
}

export const EREIGNISSE = {
  pull_request: { event_name: "pull_request", sha: KOPF, run_attempt: "1", repository: "sundartha/hermes", event: { repository: REPO_IM_EREIGNIS, action: "synchronize", pull_request: { number: PR_NUMMER, title: "Titel", head: { sha: KOPF }, base: { sha: "basis" } } } },
  merge_group: { event_name: "merge_group", sha: KOPF, run_attempt: "1", repository: "sundartha/hermes", event: { repository: REPO_IM_EREIGNIS, action: "checks_requested", merge_group: { base_sha: "basis", head_commit: { message: "Titel" } } } },
  push: { event_name: "push", sha: KOPF, run_attempt: "1", repository: "sundartha/hermes", ref: "refs/heads/master", event: { repository: REPO_IM_EREIGNIS, before: "vorher", after: KOPF } },
  schedule: { event_name: "schedule", sha: KOPF, run_attempt: "1", repository: "sundartha/hermes", ref: "refs/heads/master", event: { repository: REPO_IM_EREIGNIS, schedule: "41 3 * * *" } },
  pull_request_gemergt: geschlossenerPr(true),
  pull_request_ohne_merge_geschlossen: geschlossenerPr(false),
};

export const PR = PR_NUMMER;
export const SHA = KOPF;

const UMGEBUNG_DES_RUNNERS = ["PATH", "HOME", "TMPDIR", "LANG"];

export function runnerUmgebung(zusatz = {}) {
  return { ...Object.fromEntries(UMGEBUNG_DES_RUNNERS.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])), ...zusatz };
}

export function workflow(datei) {
  return parse(readFileSync(resolve(WURZEL, ".github/workflows", datei), "utf8"));
}

function formatiere(vorlage, ...werte) {
  return String(vorlage).replace(/\{(\d+)\}/g, (ganz, nummer) => String(werte[Number(nummer)] ?? ""));
}

const FUNKTIONEN = {
  contains: (liste, wert) => (Array.isArray(liste) ? liste.includes(wert) : String(liste ?? "").includes(wert)),
  startsWith: (text, anfang) => String(text ?? "").startsWith(anfang),
  endsWith: (text, ende) => String(text ?? "").endsWith(ende),
  fromJSON: (text) => JSON.parse(text),
  toJSON: (wert) => JSON.stringify(wert),
  format: formatiere,
};

function ohneKlammer(ausdruck) {
  return String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1").trim();
}

export function alsJavaScript(ausdruck) {
  return ohneKlammer(ausdruck)
    .split(/('[^']*')/)
    .map((teil, index) => (index % 2 ? teil : teil.replace(/\.([A-Za-z_][A-Za-z0-9_-]*)/g, (ganz, name) => `?.[${JSON.stringify(name)}]`)))
    .join("");
}

export function auswerten(ausdruck, kontext, status = GRUEN) {
  const funktionen = { ...FUNKTIONEN, ...status };
  const werte = KONTEXT_NAMEN.map((name) => kontext[name] ?? {});
  return new Function(...KONTEXT_NAMEN, ...Object.keys(funktionen), `return (${alsJavaScript(ausdruck)});`)(...werte, ...Object.values(funktionen));
}

export function laeuft(bedingung, kontext, status = GRUEN) {
  if (bedingung === undefined) return status.success();
  const ausdruck = ohneKlammer(bedingung);
  const mitStatus = STATUSFUNKTION.test(ausdruck) ? ausdruck : `success() && (${ausdruck})`;
  return Boolean(auswerten(mitStatus, kontext, status));
}

export function textMitAusdruecken(vorlage, kontext, status = GRUEN) {
  return String(vorlage).replace(/\$\{\{((?:'[^']*'|[^'])*?)\}\}/g, (ganz, ausdruck) => {
    const wert = auswerten(ausdruck, kontext, status);
    return wert === undefined || wert === null ? "" : String(wert);
  });
}

export function gruppe(concurrency, kontext) {
  return textMitAusdruecken(concurrency.group, kontext);
}

export function brichtAb(concurrency, kontext) {
  const wert = concurrency["cancel-in-progress"];
  if (wert === undefined) return false;
  if (typeof wert === "string" && /^\s*\$\{\{[\s\S]*\}\}\s*$/.test(wert)) return Boolean(auswerten(wert, kontext));
  return wert === true || wert === "true";
}

export function umgebungVon(schritt, kontext, status = GRUEN) {
  return Object.fromEntries(Object.entries(schritt.env ?? {}).map(([name, wert]) => [name, textMitAusdruecken(wert, kontext, status)]));
}

export function laufendeSchritte(job, kontext, status = GRUEN) {
  return (job.steps ?? []).filter((schritt) => laeuft(schritt.if, kontext, status));
}

export function bashSchritt(schritt, { cwd, umgebung }) {
  return skriptLauf(`Schritt „${schritt.name}“`, ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", schritt.run], { cwd, env: umgebung });
}
