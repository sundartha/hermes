import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, relative } from "node:path";

import { TYPEN, umgewandelteDatei, VORAB, WURZEL } from "./vorab-ablage.mjs";

const TYPESCRIPT = /(?<!\.d)\.ts$/;

function typescriptDateien(ordner) {
  if (!existsSync(ordner)) return [];
  const eintraege = readdirSync(ordner, { recursive: true, withFileTypes: true });
  const dateien = eintraege.filter((eintrag) => eintrag.isFile() && TYPESCRIPT.test(eintrag.name));
  return dateien.map((eintrag) => join(eintrag.parentPath, eintrag.name));
}

function wandleUm(pfad) {
  const quelle = readFileSync(pfad);
  try {
    writeFileSync(umgewandelteDatei(quelle), stripTypeScriptTypes(new TextDecoder().decode(quelle)));
    return true;
  } catch (fehler) {
    if (!["ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX", "ERR_INVALID_TYPESCRIPT_SYNTAX"].includes(fehler.code)) throw fehler;
    console.log(`Ausgelassen, Node meldet den Fehler beim Laden: ${relative(WURZEL, pfad)} (${fehler.message})`);
    return false;
  }
}

rmSync(VORAB, { recursive: true, force: true });
mkdirSync(TYPEN, { recursive: true });
const dateien = ["src", "test"].flatMap((ordner) => typescriptDateien(join(WURZEL, ordner)));
const anzahl = dateien.filter(wandleUm).length;
console.log(`${anzahl} TypeScript-Dateien vorab umgewandelt.`);
