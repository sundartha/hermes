import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ABGEBROCHEN, auswerten, bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung, textMitAusdruecken, umgebungVon } from "../helpers/workflow-ausdruck.js";
import { ROOT } from "../helpers.js";

const ATTRAPPE = join(ROOT, "test/last/bestand-teil-attrappe.mjs");
const AUSFUEHRBAR = 0o755;
const UEBERSPRUNGEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => false };
const STATUS_NACH_ERGEBNIS = [
  ["failure", ROT],
  ["cancelled", ABGEBROCHEN],
  ["skipped", UEBERSPRUNGEN],
];

const gelesen = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8") : "");
const zeilen = (datei) => gelesen(datei).split("\n").filter(Boolean);
const alsWert = (angabe, lage) => (typeof angabe === "string" && angabe.includes("${{") ? auswerten(angabe, lage) : angabe);

function nodeFuerDasProgramm(mitschrift, scheitert) {
  const ordner = neuerTempOrdner();
  const skript = `#!/bin/sh
programm=$1
case " $* " in
*"/bestand-nachbau.mjs "*" --ziel"*) exec '${process.execPath}' '${ATTRAPPE}' '${mitschrift}' '${scheitert}' "$@" ;;
esac
if [ -f "${ROOT}/$programm" ]; then shift; set -- "${ROOT}/$programm" "$@"; fi
exec '${process.execPath}' "$@"
`;
  writeFileSync(join(ordner, "node"), skript, { mode: AUSFUEHRBAR });
  return ordner;
}

function ladeHoch({ artefakte }, { angaben, ordner }) {
  const quelle = resolve(ordner, angaben.path);
  if (!existsSync(quelle) || readdirSync(quelle).length === 0) return angaben["if-no-files-found"] !== "error";
  if (artefakte.has(angaben.name) && angaben.overwrite !== "true") return false;
  const inhalt = neuerTempOrdner();
  cpSync(quelle, inhalt, { recursive: true });
  artefakte.set(angaben.name, { tage: Number(angaben["retention-days"]), inhalt });
  return true;
}

function ladeHerunter({ artefakte }, { angaben, ordner }) {
  assert.ok(angaben.name, "ein Teil lädt genau das Artefakt des vorigen Teils und nennt dessen Namen");
  if (!artefakte.has(angaben.name)) return false;
  const { inhalt } = artefakte.get(angaben.name);
  cpSync(inhalt, resolve(ordner, angaben.path ?? "."), { recursive: true });
  return true;
}

const ARTEFAKT_AKTIONEN = { "actions/upload-artifact": ladeHoch, "actions/download-artifact": ladeHerunter };

async function fuehreSchrittAus(welt, schritt, { lage, ordner, status }) {
  const [ohneVersion] = (schritt.uses ?? "").split("@");
  const aktion = ARTEFAKT_AKTIONEN[ohneVersion];
  if (aktion) {
    const angaben = Object.fromEntries(Object.entries(schritt.with).map(([name, wert]) => [name, textMitAusdruecken(wert, lage, status).trim()]));
    return { gelungen: aktion(welt, { angaben, ordner }), outputs: {} };
  }
  if (!schritt.run) return { gelungen: true, outputs: {} };
  const ausgaben = join(neuerTempOrdner(), "ausgaben");
  const umgebung = runnerUmgebung({
    ...lage.env,
    ...umgebungVon(schritt, lage, status),
    RUNNER_TEMP: lage.runner.temp,
    GITHUB_OUTPUT: ausgaben,
    GITHUB_STEP_SUMMARY: join(neuerTempOrdner(), "zusammenfassung"),
    PATH: `${welt.node}${delimiter}${process.env.PATH}`,
  });
  const lauf = await bashSchritt({ ...schritt, run: textMitAusdruecken(schritt.run, lage, status) }, { cwd: ordner, umgebung });
  welt.ausgaben.push(lauf.ausgabe);
  return { gelungen: lauf.status === 0, outputs: Object.fromEntries(zeilen(ausgaben).map((zeile) => zeile.split(/=(.*)/s).slice(0, 2))) };
}

async function fuehreJobAus(welt, job, vorgabe) {
  const ordner = neuerTempOrdner();
  const temp = join(neuerTempOrdner(), "temp");
  mkdirSync(temp);
  const lage = { ...vorgabe, runner: { temp }, steps: {} };
  lage.env = umgebungVon(welt.ablauf, lage);
  lage.env = { ...lage.env, ...umgebungVon(job, lage) };
  let status = GRUEN;
  for (const schritt of job.steps) {
    if (!laeuft(schritt.if, lage, status)) continue;
    const { gelungen, outputs } = await fuehreSchrittAus(welt, schritt, { lage, ordner, status });
    if (schritt.id) lage.steps[schritt.id] = { outputs, outcome: gelungen ? "success" : "failure" };
    if (!gelungen && !alsWert(schritt["continue-on-error"], lage)) status = ROT;
  }
  const outputs = Object.fromEntries(Object.entries(job.outputs ?? {}).map(([name, wert]) => [name, textMitAusdruecken(wert, lage, status)]));
  return { result: status === GRUEN ? "success" : "failure", outputs };
}

function auspraegungen(job, lage) {
  if (!job.strategy?.matrix) return [{}];
  const [[name, angabe], ...weitere] = Object.entries(job.strategy.matrix);
  assert.deepEqual(weitere, [], "die Teile sind die einzige Matrix");
  return alsWert(angabe, lage).map((wert) => ({ [name]: wert }));
}

async function fuehreAlleAuspraegungenAus(welt, job, lage) {
  const alle = auspraegungen(job, lage);
  if (alle.length > 1) {
    const { "max-parallel": gleichzeitig, "fail-fast": brichtAb = true } = job.strategy;
    assert.deepEqual({ gleichzeitig, brichtAb }, { gleichzeitig: 1, brichtAb: true }, "die Teile laufen nacheinander, und nach einem roten startet keiner mehr");
  }
  let ergebnis = { result: "success", outputs: {} };
  for (const [stelle, matrix] of alle.entries()) {
    const strategy = { "job-index": stelle, "job-total": alle.length, "max-parallel": 1, "fail-fast": true };
    ergebnis = await fuehreJobAus(welt, job, { ...lage, matrix, strategy });
    if (ergebnis.result !== "success") return ergebnis;
  }
  return ergebnis;
}

function statusVor(needs) {
  const ergebnisse = Object.values(needs).map(({ result }) => result);
  return STATUS_NACH_ERGEBNIS.find(([ergebnis]) => ergebnisse.includes(ergebnis))?.[1] ?? GRUEN;
}

export async function spieleAblaufNach(ablauf, lage, { scheitert = "keiner" } = {}) {
  const mitschrift = join(neuerTempOrdner(), "gebaut");
  const welt = { ablauf, artefakte: new Map(), ausgaben: [], node: nodeFuerDasProgramm(mitschrift, scheitert) };
  const jobs = {};
  const bauende = new Set();
  for (const [name, job] of Object.entries(ablauf.jobs)) {
    const needs = Object.fromEntries([job.needs ?? []].flat().map((vorher) => [vorher, jobs[vorher]]));
    assert.ok(!Object.values(needs).includes(undefined), `${name} steht in der Datei nach den Jobs, auf die er wartet`);
    const startet = laeuft(job.if, { ...lage, needs }, statusVor(needs));
    const bisher = zeilen(mitschrift).length;
    jobs[name] = startet ? await fuehreAlleAuspraegungenAus(welt, job, { ...lage, needs }) : { result: "skipped", outputs: {} };
    if (zeilen(mitschrift).length > bisher) bauende.add(name);
  }
  return {
    gelaufen: Object.keys(jobs).filter((name) => jobs[name].result !== "skipped"),
    gruen: Object.values(jobs).every(({ result }) => result !== "failure"),
    bauende: [...bauende],
    gebaut: zeilen(mitschrift).map((zeile) => JSON.parse(zeile)),
    ausgabe: welt.ausgaben.join(""),
    artefakte: [...welt.artefakte].map(([name, { tage, inhalt }]) => ({
      name,
      tage,
      beschreibung: JSON.parse(readFileSync(join(inhalt, "beschreibung.json"), "utf8")),
      teile: JSON.parse(readFileSync(join(inhalt, "bestand.dump"), "utf8")),
    })),
  };
}
