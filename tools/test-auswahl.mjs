import { posix } from "node:path";

import { TESTDATEI } from "./pruefen.mjs";
import { NENNT_DATEIEN, genannteNamen } from "./website-auswahl.mjs";

export const TESTNAME = /\.test\.[cm]?[jt]s$/;
const HERMES_CODE = /^(?:(?:src|elevenlabs|\.github)\/|package(?:-lock)?\.json$)/;
const WURZELORDNER = ".";

function nachDateiname(pfade) {
  const gleichnamige = new Map();
  for (const pfad of pfade) {
    const name = posix.basename(pfad);
    gleichnamige.set(name, [...(gleichnamige.get(name) ?? []), pfad]);
  }
  return gleichnamige;
}

function nennungen({ pfade, lies, bekannt }) {
  const gleichnamige = nachDateiname(bekannt);
  const nennende = new Map();
  for (const datei of pfade.filter((pfad) => NENNT_DATEIEN.test(pfad))) {
    for (const name of genannteNamen(lies(datei))) {
      const aufgeloest = [posix.dirname(datei), WURZELORDNER].map((ordner) => posix.join(ordner, name).replace(/\/$/, ""));
      const ziele = name.includes("/") ? aufgeloest : (gleichnamige.get(name) ?? []);
      for (const ziel of ziele) {
        if (!nennende.has(ziel)) nennende.set(ziel, new Set());
        nennende.get(ziel).add(datei);
      }
    }
  }
  return nennende;
}

function werNennt(pfad, nennende) {
  const andere = [...(nennende.get(pfad) ?? [])].filter((datei) => datei !== pfad);
  const ordner = posix.dirname(pfad);
  if (andere.length > 0 || TESTNAME.test(pfad) || ordner === WURZELORDNER) return andere;
  return nennende.get(ordner) ?? [];
}

export function testAuswahl({ pfade, lies, geaenderte }) {
  if (geaenderte.some((pfad) => HERMES_CODE.test(pfad))) return { alle: true, dateien: [] };
  const nennende = nennungen({ pfade, lies, bekannt: new Set([...pfade, ...geaenderte]) });
  const erreicht = new Set(geaenderte);
  for (const pfad of erreicht) {
    for (const datei of werNennt(pfad, nennende)) erreicht.add(datei);
  }
  return { alle: false, dateien: pfade.filter((pfad) => TESTDATEI.test(pfad) && erreicht.has(pfad)) };
}
