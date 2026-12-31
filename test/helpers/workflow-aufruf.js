import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { GRUEN, ROT, bashSchritt, laeuft, runnerUmgebung, textMitAusdruecken, umgebungVon } from "./workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const HERMES_REPO = "sundartha/hermes";
const CHECKOUT = /^actions\/checkout@/;
const STUMMEL = {
  gh: '#!/bin/sh\necho "$*" >> "$GH_PROTOKOLL"\nexit 0\n',
  docker: "#!/bin/sh\nexit 1\n",
};

export function istHermesCheckout(schritt) {
  return CHECKOUT.test(String(schritt.uses ?? "")) && schritt.with?.repository === HERMES_REPO;
}

export function arbeitsplatz(name) {
  const ordner = mkdtempSync(join(tmpdir(), `${name}-`));
  const platz = { ordner, arbeit: join(ordner, "arbeit"), runnerTemp: join(ordner, "runner-temp"), bin: join(ordner, "bin"), ghProtokoll: join(ordner, "gh.log") };
  for (const pfad of [platz.arbeit, platz.runnerTemp, platz.bin]) mkdirSync(pfad, { recursive: true });
  for (const [befehl, inhalt] of Object.entries(STUMMEL)) {
    writeFileSync(join(platz.bin, befehl), inhalt);
    chmodSync(join(platz.bin, befehl), 0o755);
  }
  writeFileSync(platz.ghProtokoll, "");
  return { ...platz, aufraeumen: () => rmSync(ordner, { recursive: true, force: true }) };
}

export function schreibeDateien(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(join(ordner, pfad, ".."), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

export function sparseErlaubt(checkout, pfad) {
  const sparse = checkout.with?.["sparse-checkout"];
  if (sparse === undefined) return true;
  const zeilen = String(sparse).split("\n");
  const eintraege = zeilen.map((zeile) => zeile.trim().replace(/\/$/, "")).filter((zeile) => zeile !== "");
  return eintraege.some((eintrag) => pfad === eintrag || pfad.startsWith(`${eintrag}/`));
}

function hermesAuschecken(checkout, ziel) {
  cpSync(join(WURZEL, "package.json"), join(ziel, "package.json"));
  for (const pfad of ["tools", ".github/workflows/ci.yml"]) {
    if (sparseErlaubt(checkout, pfad)) cpSync(join(WURZEL, pfad), join(ziel, pfad), { recursive: true });
  }
}

function grundUmgebung(platz) {
  return runnerUmgebung({ PATH: `${platz.bin}:${process.env.PATH}`, RUNNER_TEMP: platz.runnerTemp, GITHUB_WORKSPACE: platz.arbeit, GITHUB_REPOSITORY: "sundartha/bausystem", GH_PROTOKOLL: platz.ghProtokoll });
}

function ausgabenAus(datei) {
  if (!existsSync(datei)) return {};
  const zeilen = readFileSync(datei, "utf8").split("\n").filter((zeile) => zeile.includes("="));
  return Object.fromEntries(zeilen.map((zeile) => [zeile.slice(0, zeile.indexOf("=")), zeile.slice(zeile.indexOf("=") + 1)]));
}

async function schrittAusfuehren(schritt, { kontext, platz, workflowUmgebung, zusatzUmgebung, aktionScheitert = () => false }) {
  if (schritt.run === undefined) {
    if (istHermesCheckout(schritt)) hermesAuschecken(schritt, join(platz.arbeit, String(schritt.with?.path ?? "")));
    return { status: aktionScheitert(schritt) ? 1 : 0, ausgabe: "", outputs: {} };
  }
  const ausgabeDatei = mkdtempSync(join(platz.ordner, "ausgabe-")) + "/ausgabe";
  const umgebungsDatei = join(platz.ordner, "github-env");
  const umgebung = { ...grundUmgebung(platz), ...zusatzUmgebung, ...workflowUmgebung, ...ausgabenAus(umgebungsDatei), ...umgebungVon(schritt, kontext), GITHUB_OUTPUT: ausgabeDatei, GITHUB_ENV: umgebungsDatei };
  const lauf = await bashSchritt(schritt, { cwd: platz.arbeit, umgebung });
  return { ...lauf, outputs: ausgabenAus(ausgabeDatei) };
}

export async function jobAusfuehren(workflow, jobName, { kontext, platz, zusatzUmgebung = {}, aktionScheitert }) {
  const job = workflow.jobs[jobName];
  const workflowUmgebung = umgebungVon({ env: workflow.env ?? {} }, kontext);
  const steps = {};
  const gelaufen = [];
  const istRot = () => gelaufen.some(({ schritt, status }) => status !== 0 && schritt["continue-on-error"] !== true);
  for (const schritt of job.steps ?? []) {
    const stand = { ...kontext, steps };
    if (!laeuft(schritt.if, stand, istRot() ? ROT : GRUEN)) continue;
    const ergebnis = await schrittAusfuehren(schritt, { kontext: stand, platz, workflowUmgebung, zusatzUmgebung, aktionScheitert });
    gelaufen.push({ schritt, ...ergebnis });
    if (schritt.id !== undefined) steps[schritt.id] = { outputs: ergebnis.outputs, outcome: ergebnis.status === 0 ? "success" : "failure" };
  }
  const rot = istRot();
  const ausgaben = Object.fromEntries(Object.entries(job.outputs ?? {}).map(([name, wert]) => [name, textMitAusdruecken(wert, { ...kontext, steps })]));
  return { rot, gelaufen, ausgaben, ghAufrufe: readFileSync(platz.ghProtokoll, "utf8") };
}
