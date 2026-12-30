import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ladeLasttest, NACHTS, umgebungImSchritt, zusammenfassungDesAnsturms } from "../helpers/lasttest-reihe.js";
import { bashSchritt, GRUEN, laeuft, ROT, runnerUmgebung, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { artefakt } from "./github-artefakte.js";
import { ohneAuszeichnung, zellen } from "./lasttest-zusammenfassung-welt.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const VORSPANN = new URL("./github-artefakte-vorspann.mjs", import.meta.url).href;
const GH = fileURLToPath(new URL("./gh-attrappe.mjs", import.meta.url));
const AUSFUEHRBAR = 0o755;
const LAUF_TOKEN = "lauf-token-nur-im-test";
export const DIESER_LAUF = 4711;
const DURCHGAENGE = [1, 2, 3, 4, 5];
const RESSOURCEN_DER_SEITE = "\n## Ressourcen\n\n| Ressource | Auslastung |\n|---|---|\n| Datenbank | CPU: höchstens 98.3 % |\n";
export const COMMIT = "d2524befd5ea0a8a531af69d2609608f53bd8840";
export const GROESSE = Object.freeze({ server: { anzahl: 2, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 0.1, speicherMb: 256 } });

const MESSPROGRAMM = `#!/bin/sh
[ -n "$TEST_DATEIEN" ] || exit 1
while [ "$1" != --ergebnisse ]; do shift; done
mkdir -p "$2"
cp -R "$TEST_DATEIEN/." "$2"
exit "$TEST_STATUS"
`;
const ECHTES_PROGRAMM = `#!/bin/sh
skript="$1"
shift
exec '${process.execPath}' --import '${VORSPANN}' "${WURZEL}/$skript" "$@"
`;
const GH_PROGRAMM = `#!/bin/sh
exec '${process.execPath}' '${GH}' "$@"
`;

const bericht = (angekommen) => `${angekommen} von 1000 Käufern kamen angemeldet in ihrem Konto an.\n${RESSOURCEN_DER_SEITE}`;

export function gemessen(angekommen, abweichend = {}) {
  const ergebnis = {
    commit: COMMIT,
    groesse: GROESSE,
    gueltig: true,
    kaeufer: 1000,
    angekommen,
    gescheitert: [{ schritt: "Rückkehr", grund: "Zeitüberschreitung", anzahl: 1000 - angekommen }],
    wartezeitMs: { durchschnitt: 4000, p95: 8500 },
    rufnummern: { anzahl: angekommen, alleNachMs: 143_000 },
    gescheiterteLadevorgaenge: 0,
    ...abweichend,
  };
  return { "ergebnis.json": JSON.stringify(ergebnis), "bericht.md": bericht(angekommen) };
}
export const ungueltig = (angekommen, grund) => gemessen(angekommen, { gueltig: false, grund });
export const gescheitertVorDerMessung = (grund) => ({ "bericht.md": `Kein Ergebnis. ${grund}\n` });
export const gescheitertNachDerMessung = (angekommen, grund) => ({ "bericht.md": `${bericht(angekommen)}\nDie Messung ist fertig, danach ist der Lauf gescheitert. ${grund}\n` });
export const NICHTS_ABGELEGT = undefined;

export function frueher(laufJson, { dateien = { "lauf.json": JSON.stringify(laufJson) }, download, ...angaben } = {}) {
  return { dateien, download, angaben };
}

function beiGithub(vorherAeltesterZuerst) {
  const eintraege = vorherAeltesterZuerst.map(({ dateien, download, angaben }, stelle) => ({
    artefakt: artefakt({ lauf: 100 + stelle, alterTage: vorherAeltesterZuerst.length - stelle, name: "lasttest-ansturm", ...angaben }),
    dateien,
    download,
  }));
  const jedesZweite = (rest) => eintraege.filter((_, stelle) => stelle % 2 === rest);
  return [...jedesZweite(1), ...jedesZweite(0)];
}

function umgebungMitGithub({ vorher, github, fristMs }) {
  const datei = join(neuerTempOrdner(), "artefakte.json");
  writeFileSync(datei, JSON.stringify(beiGithub(vorher)));
  return { TEST_ARTEFAKTE_DATEI: datei, TEST_GITHUB: github, TEST_LAUF_TOKEN: LAUF_TOKEN, ...(fristMs === undefined ? {} : { VERLAUF_FRIST_MS: String(fristMs) }) };
}

function schreibe(ordner, dateien) {
  for (const [name, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, name)), { recursive: true });
    writeFileSync(join(ordner, name), inhalt);
  }
}

function leseDateien(pfad) {
  if (!existsSync(pfad)) return {};
  if (statSync(pfad).isFile()) return { [basename(pfad)]: readFileSync(pfad, "utf8") };
  const namen = readdirSync(pfad, { recursive: true }).filter((name) => statSync(join(pfad, name)).isFile());
  return Object.fromEntries(namen.map((name) => [name, readFileSync(join(pfad, name), "utf8")]));
}

function ladeHoch(artefakte, { name, path: pfad, overwrite: ueberschreiben }, ordner) {
  const dateien = leseDateien(resolve(ordner, pfad.trim()));
  if (Object.keys(dateien).length === 0) return;
  assert.ok(!artefakte.has(name) || String(ueberschreiben) === "true", `GitHub lehnt ein zweites Artefakt mit dem Namen ${name} ab, wenn der Job neu gestartet wird`);
  artefakte.set(name, dateien);
}

function ladeHerunter(artefakte, { name, pattern, path: pfad = ".", "merge-multiple": ohneOrdner }, ordner) {
  const muster = new RegExp(`^${(name ?? pattern ?? "*").replaceAll("*", ".*")}$`);
  const treffer = [...artefakte].filter(([artefakt]) => muster.test(artefakt));
  assert.ok(name === undefined || treffer.length > 0, `das Artefakt ${name} gibt es nicht`);
  const einzelnesOhneUnterordner = treffer.length === 1;
  const direkt = einzelnesOhneUnterordner || String(ohneOrdner) === "true";
  for (const [artefakt, dateien] of treffer) schreibe(resolve(ordner, pfad, direkt ? "." : artefakt), dateien);
}

function bewegeArtefakte(artefakte, schritt, { lage, ordner }) {
  const angaben = Object.fromEntries(Object.entries(schritt.with ?? {}).map(([name, wert]) => [name, textMitAusdruecken(wert, lage)]));
  if (schritt.uses?.startsWith("actions/upload-artifact@")) ladeHoch(artefakte, angaben, ordner);
  if (schritt.uses?.startsWith("actions/download-artifact@")) ladeHerunter(artefakte, angaben, ordner);
}

async function fuehreJobAus({ ablauf, job, lage, artefakte, programm, umgebung = {} }) {
  const ordner = neuerTempOrdner();
  const befehle = neuerTempOrdner();
  const seite = join(befehle, "seite.md");
  writeFileSync(seite, "");
  writeFileSync(join(befehle, "node"), programm, { mode: AUSFUEHRBAR });
  writeFileSync(join(befehle, "gh"), GH_PROGRAMM, { mode: AUSFUEHRBAR });
  const { ref } = lage.github;
  const vomRunner = { GITHUB_SHA: COMMIT, GITHUB_REF: ref, GITHUB_REF_NAME: ref.replace("refs/heads/", ""), GITHUB_REPOSITORY: "sundartha/hermes", GITHUB_RUN_ID: String(DIESER_LAUF), GITHUB_SERVER_URL: "https://github.com", GITHUB_STEP_SUMMARY: seite, PATH: `${befehle}${delimiter}${process.env.PATH}` };
  const ausgaben = [];
  let status = GRUEN;
  for (const schritt of job.steps) {
    if (!laeuft(schritt.if, lage, status)) continue;
    bewegeArtefakte(artefakte, schritt, { lage, ordner });
    if (!schritt.run) continue;
    const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung: runnerUmgebung({ ...umgebungImSchritt({ ablauf, job, schritt }, lage), ...vomRunner, ...umgebung }) });
    ausgaben.push(lauf.ausgabe);
    if (lauf.status !== 0) status = ROT;
  }
  return { rot: status === ROT, seite: readFileSync(seite, "utf8"), ausgabe: ausgaben.join("\n") };
}

export function neuerNachtlauf({ vorher = [], zweig = "master", github = "antwortet", fristMs } = {}) {
  const ablauf = ladeLasttest();
  const { ansturm } = ablauf.jobs;
  const artefakte = new Map();
  const start = NACHTS(DIESER_LAUF);
  const lage = { github: { ...start.github, ref: `refs/heads/${zweig}`, token: LAUF_TOKEN }, needs: { groesse: { result: "success", outputs: { groesse: JSON.stringify(GROESSE) } }, ansturm: { result: "success", outputs: {} } } };
  assert.deepEqual(ansturm.strategy?.matrix?.durchgang, DURCHGAENGE, "der Job ansturm läuft in fünf Durchgängen");

  async function miss(durchgang, dateien) {
    const vorlage = neuerTempOrdner();
    if (dateien) schreibe(vorlage, dateien);
    const umgebung = dateien ? { TEST_DATEIEN: vorlage, TEST_STATUS: dateien["ergebnis.json"] ? "0" : "1" } : {};
    await fuehreJobAus({ ablauf, job: ansturm, lage: { ...lage, matrix: { durchgang } }, artefakte, programm: MESSPROGRAMM, umgebung });
  }

  async function fasseZusammen() {
    const { rot, seite, ausgabe } = await fuehreJobAus({ ablauf, job: zusammenfassungDesAnsturms(ablauf).job, lage, artefakte, programm: ECHTES_PROGRAMM, umgebung: umgebungMitGithub({ vorher, github, fristMs }) });
    const abgelegt = artefakte.get("lasttest-ansturm");
    return { rot, seite: seite.trimStart(), ausgabe, laufJson: abgelegt?.["lauf.json"] && JSON.parse(abgelegt["lauf.json"]) };
  }

  return { miss, fasseZusammen };
}

export const nachtlaufMit = (...durchgaenge) => nachtlaufNach({}, ...durchgaenge);

export async function nachtlaufNach(vorgeschichte, ...durchgaenge) {
  assert.equal(durchgaenge.length, DURCHGAENGE.length);
  const lauf = neuerNachtlauf(vorgeschichte);
  for (const [stelle, dateien] of durchgaenge.entries()) await lauf.miss(stelle + 1, dateien);
  return lauf.fasseZusammen();
}

export function ueberDurchgang(seite, nummer) {
  const genannt = new RegExp(`\\bDurchgang ${nummer}\\b`);
  const zeilen = seite.split("\n").filter((zeile) => genannt.test(zeile) || (zeile.startsWith("|") && zellen(zeile)[0] === String(nummer)));
  return zeilen.map(ohneAuszeichnung).join("\n");
}
