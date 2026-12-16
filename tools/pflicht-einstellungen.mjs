import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LISTE = "src/konfiguration/pflicht-einstellungen.json";
const BEISPIEL = ".env.example";
const CONFIG = "src/config.ts";
const KONFIGURATION = "src/konfiguration";
const QUELLE = /\.[cm]?[jt]s$/;
const NAME = "[A-Z][A-Z0-9_]*";
const OHNE_STANDARD = new RegExp(`\\benv\\.(${NAME}) \\?\\? ""|\\btextEnv\\(env\\.(${NAME}), ""\\)`, "g");
const MIT_STANDARD = new RegExp(`\\benv\\.(${NAME}) \\?\\? ["'][^"']|\\btextEnv\\(env\\.(${NAME}), ["'][^"']`, "g");
const GELESEN = new RegExp(`\\benv\\.(${NAME})\\b`, "g");
const ERSTES_ARGUMENT = 2;
const BEISPIEL_ZEILE = new RegExp(`^(${NAME})=(.*)$`);

function quellDateien(wurzel) {
  const dateien = [];
  const config = join(wurzel, CONFIG);
  if (existsSync(config)) dateien.push(config);
  const sammle = (ordner) => {
    for (const eintrag of readdirSync(ordner, { withFileTypes: true })) {
      const pfad = join(ordner, eintrag.name);
      if (eintrag.isDirectory()) sammle(pfad);
      else if (QUELLE.test(eintrag.name)) dateien.push(pfad);
    }
  };
  if (existsSync(join(wurzel, KONFIGURATION))) sammle(join(wurzel, KONFIGURATION));
  return dateien;
}

function treffer(text, muster) {
  return [...text.matchAll(muster)].map((fund) => fund[1] ?? fund[2]);
}

function lesestellen(wurzel) {
  const ohneStandard = new Set();
  const mitStandard = new Set();
  const gelesen = new Set();
  for (const datei of quellDateien(wurzel)) {
    const text = readFileSync(datei, "utf8");
    for (const name of treffer(text, OHNE_STANDARD)) ohneStandard.add(name);
    for (const name of treffer(text, MIT_STANDARD)) mitStandard.add(name);
    for (const name of treffer(text, GELESEN)) gelesen.add(name);
  }
  return { ohneStandard, mitStandard, gelesen };
}

function beispielWerte(wurzel) {
  const werte = new Map();
  const pfad = join(wurzel, BEISPIEL);
  if (!existsSync(pfad)) return werte;
  for (const zeile of readFileSync(pfad, "utf8").split("\n")) {
    const fund = zeile.match(BEISPIEL_ZEILE);
    if (!fund) continue;
    const [, name, rest] = fund;
    werte.set(name, rest.split("#")[0].trim());
  }
  return werte;
}

export function abgleich(wurzel) {
  const liste = JSON.parse(readFileSync(join(wurzel, LISTE), "utf8"));
  const namen = new Set(liste.map((eintrag) => eintrag.name));
  const { ohneStandard, mitStandard, gelesen } = lesestellen(wurzel);
  const beispiel = beispielWerte(wurzel);
  const befunde = [];
  for (const name of [...ohneStandard].sort()) {
    if (!namen.has(name)) befunde.push(`${name}: wird ohne Standard gelesen, steht aber nicht in ${LISTE}`);
  }
  for (const eintrag of liste) {
    const { name, pflicht } = eintrag;
    if (!gelesen.has(name)) befunde.push(`${name}: steht in ${LISTE}, wird aber nirgends gelesen`);
    if (mitStandard.has(name)) befunde.push(`${name}: steht in ${LISTE}, wird aber mit nicht leerem Standard gelesen`);
    if (!beispiel.has(name)) befunde.push(`${name}: steht in ${LISTE}, fehlt aber in ${BEISPIEL}`);
    else if (pflicht.includes("lokal") && beispiel.get(name) === "") befunde.push(`${name}: ist lokal Pflicht, in ${BEISPIEL} aber leer`);
  }
  return befunde;
}

export function main(argumente = process.argv.slice(ERSTES_ARGUMENT)) {
  const wurzel = resolve(argumente[0] ?? ".");
  const befunde = abgleich(wurzel);
  for (const befund of befunde) console.error(`Pflicht-Einstellungen: ${befund}`);
  if (befunde.length === 0) console.log("Pflicht-Einstellungen: Liste, Code und .env.example stimmen überein.");
  return befunde.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main();
