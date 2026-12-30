import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const WURZEL = resolve(import.meta.dirname, "..");
export const VORAB = join(WURZEL, ".vorab");
export const TYPEN = join(VORAB, "typen");
export const KOMPILIERT = join(VORAB, "kompiliert");

export function pruefwert(inhalt) {
  return hash("sha256", inhalt);
}

export function umgewandelteDatei(quelle) {
  return join(TYPEN, `${pruefwert(quelle)}.js`);
}

export function buendelDatei(optionen) {
  return join(VORAB, "buendel", `${pruefwert(JSON.stringify(optionen))}.json`);
}

export function liesWennDa(pfad) {
  try {
    return readFileSync(pfad);
  } catch (fehler) {
    if (fehler.code === "ENOENT") return undefined;
    throw fehler;
  }
}
