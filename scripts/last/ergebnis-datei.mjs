import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { env } from "node:process";

import { ohneGeheimnisse } from "./vorab.mjs";

const EXIT_ROT = 1;
const OHNE_ERGEBNIS = "Der Lauf wurde ohne Ergebnis beendet";

export function schreibeOhneGeheimnisse(datei, json) {
  mkdirSync(dirname(datei), { recursive: true });
  writeFileSync(datei, ohneGeheimnisse(json, env));
}

export function legeErgebnisAb(inhalt, umgebung, schreibe) {
  if (!umgebung.ERGEBNIS_DATEI) return;
  schreibe(umgebung.ERGEBNIS_DATEI, JSON.stringify({ art: umgebung.ART, commit: umgebung.GITHUB_SHA, ...inhalt }));
}

export async function beendeMitErgebnis(arbeit) {
  legeErgebnisAb({ abbruch: OHNE_ERGEBNIS }, env, schreibeOhneGeheimnisse);
  try {
    process.exit(await arbeit());
  } catch (fehler) {
    console.error(fehler.message);
    legeErgebnisAb({ abbruch: fehler.message }, env, schreibeOhneGeheimnisse);
    process.exit(EXIT_ROT);
  }
}
