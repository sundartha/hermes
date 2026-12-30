import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { buendelDatei, liesWennDa, pruefwert } from "./vorab-ablage.mjs";

let legtAb = false;
let anzahl = 0;

function unveraendert({ absWorkingDir }, pruefwerte) {
  return Object.entries(pruefwerte).every(([eingabe, wert]) => {
    const inhalt = liesWennDa(resolve(absWorkingDir, eingabe));
    return inhalt !== undefined && pruefwert(inhalt) === wert;
  });
}

function abgelegt(optionen) {
  const eintrag = liesWennDa(buendelDatei(optionen));
  if (eintrag === undefined) return undefined;
  const { pruefwerte, ergebnis } = JSON.parse(eintrag);
  return unveraendert(optionen, pruefwerte) ? ergebnis : undefined;
}

function legeAb(optionen, { metafile, outputFiles }) {
  const pruefwerte = Object.fromEntries(Object.keys(metafile.inputs).map((eingabe) => [eingabe, pruefwert(readFileSync(resolve(optionen.absWorkingDir, eingabe)))]));
  const ergebnis = { metafile, outputFiles: outputFiles.map(({ path, text }) => ({ path, text })) };
  const ziel = buendelDatei(optionen);
  mkdirSync(dirname(ziel), { recursive: true });
  writeFileSync(ziel, JSON.stringify({ pruefwerte, ergebnis }));
  anzahl += 1;
}

export function buildSync(optionen) {
  const vorhanden = abgelegt(optionen);
  if (vorhanden) return vorhanden;
  const ergebnis = createRequire(import.meta.url)("esbuild").buildSync(optionen);
  if (legtAb) legeAb(optionen, ergebnis);
  return ergebnis;
}

export async function buendelAblegen(laden) {
  legtAb = true;
  try {
    await laden();
  } finally {
    legtAb = false;
  }
  return anzahl;
}
