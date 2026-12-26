import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { COMMIT, ERSATZ, ZUGAENGE } from "./staging-zugaenge.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const VORSPANN = new URL("./modus-netz-vorspann.mjs", import.meta.url).href;
const AUSFUEHRBAR = 0o755;
const EIGENES_PROGRAMM = /\bscripts\/last\//;
const NPM_CI = "./.github/actions/node-npm-ci";
const { STAGING_ERSATZ_ADRESSE, GITHUB_SHA, ...SECRETS } = ZUGAENGE;

function legeNodeAn(ordner, render) {
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  const netz = `RENDER_API_URL='${render.adresse}' TEST_WELT='${render.adresse}' TEST_STAGING='${STAGING_ADRESSE}' TEST_ERSATZ='${ERSATZ}'`;
  const nurModusLaeuftWirklich = `#!/bin/sh\n[ "$1" = scripts/last/modus.mjs ] || exit 0\nshift\n${netz} exec '${process.execPath}' --import '${VORSPANN}' '${WURZEL}/scripts/last/modus.mjs' "$@"\n`;
  writeFileSync(join(programme, "node"), nurModusLaeuftWirklich, { mode: AUSFUEHRBAR });
  return programme;
}

function leseAblage(pfad) {
  if (!existsSync(pfad)) return {};
  const [ordner, namen] = statSync(pfad).isDirectory() ? [pfad, readdirSync(pfad)] : [dirname(pfad), [basename(pfad)]];
  return Object.fromEntries(namen.map((name) => [name, readFileSync(join(ordner, name), "utf8")]));
}

function pruefeVorbereitet(job, schritt) {
  const davor = job.steps.slice(0, job.steps.indexOf(schritt)).map(({ uses }) => uses ?? "");
  assert.ok(davor.some((uses) => uses.startsWith("actions/checkout@")), `vor „${schritt.name}“ ist das Repo ausgecheckt`);
  assert.ok(davor.includes(NPM_CI), `vor „${schritt.name}“ sind Node und die Pakete installiert`);
}

const alsFehlerAnmerkung = (ausgabe) => ausgabe.split("\n").filter((zeile) => zeile.startsWith("::error"));

function stelleRunner(render, job) {
  const ablauf = ladeLasttest();
  const ordner = neuerTempOrdner();
  const seite = join(ordner, "seite.md");
  writeFileSync(seite, "");
  const start = VON_HAND("voll");
  const lage = { ...start, github: { ...start.github, sha: COMMIT, workspace: ordner }, runner: { temp: ordner }, secrets: SECRETS, vars: { STAGING_ERSATZ_ADRESSE } };
  const vomRunner = { GITHUB_SHA, GITHUB_STEP_SUMMARY: seite, GITHUB_OUTPUT: join(ordner, "ausgaben"), PATH: `${legeNodeAn(ordner, render)}${delimiter}${process.env.PATH}` };
  const lageIm = (schritt) => ({ ...lage, env: umgebungImSchritt({ ablauf, job, schritt }, lage) });
  return {
    startet: (schritt, status) => laeuft(schritt.if, lageIm(schritt), status),
    fuehreAus: (schritt) => bashSchritt(schritt, { cwd: ordner, umgebung: runnerUmgebung({ ...lageIm(schritt).env, ...vomRunner }) }),
    legeAb: (schritt) => leseAblage(resolve(ordner, textMitAusdruecken(schritt.with.path, lageIm(schritt)).trim())),
    seite: () => readFileSync(seite, "utf8"),
  };
}

export async function fahreJob(render, job) {
  const runner = stelleRunner(render, job);
  const lastlauf = lastlaufSchritt(job);
  const ergebnis = { ausgabe: "", beimLastlauf: undefined, artefakt: {} };
  let status = GRUEN;
  const starteProgramm = async (schritt) => {
    pruefeVorbereitet(job, schritt);
    if (schritt === lastlauf) ergebnis.beimLastlauf = render.stand();
    const lauf = await runner.fuehreAus(schritt);
    ergebnis.ausgabe += lauf.ausgabe;
    if (lauf.status !== 0 && !schritt["continue-on-error"]) status = ROT;
  };
  for (const schritt of job.steps) {
    if (!runner.startet(schritt, status)) continue;
    if (schritt.uses?.startsWith("actions/upload-artifact@")) Object.assign(ergebnis.artefakt, runner.legeAb(schritt));
    if (EIGENES_PROGRAMM.test(schritt.run ?? "")) await starteProgramm(schritt);
  }
  const aufDerSeite = [runner.seite(), ...alsFehlerAnmerkung(ergebnis.ausgabe)].join("\n");
  return { ...ergebnis, aufDerSeite, faerbtRot: status === ROT && !job["continue-on-error"] };
}
