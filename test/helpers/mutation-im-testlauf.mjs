import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

export const testdatei = process.argv[3];
export const OHNE_FEHLER = "ohne Fehler";

const { PROBE_REPO, PROBE_MERK } = process.env;

function ersteAbweichung(datei) {
  const [hier, original] = [process.cwd(), PROBE_REPO].map((ordner) => readFileSync(join(ordner, datei), "utf8").split("\n"));
  return hier.find((zeile, index) => zeile !== original[index])?.trim();
}

export function fehlerzeile() {
  const dateien = readdirSync(join(PROBE_REPO, "src"), { recursive: true }).filter((name) => /\.[mc]?[jt]s$/.test(name)).map((name) => join("src", name));
  return dateien.map(ersteAbweichung).find((zeile) => zeile !== undefined) ?? OHNE_FEHLER;
}

export const mitFehler = () => fehlerzeile() !== OHNE_FEHLER;

export function merke(name, zeile) {
  appendFileSync(join(PROBE_MERK, name), `${zeile}\n`);
}

export function merkeLauf() {
  merke("laeufe.jsonl", JSON.stringify({ testdatei, fehlerzeile: fehlerzeile() }));
}

export function gemerkteLaeufe() {
  return readFileSync(join(PROBE_MERK, "laeufe.jsonl"), "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile));
}
