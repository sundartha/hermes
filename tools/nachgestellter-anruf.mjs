import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { karteAus, zuordnung } from "./bausteine.mjs";
import { betroffeneTests, SZENARIO_ORDNER, TESTDATEI } from "./pruefen.mjs";

export const ANRUF_BAUSTEINE = ["anrufe", "telefonie", "elevenlabs"];
export const ANRUF_BEGRIFFE = Object.freeze([
  "src/begriffe/failure-reason.ts",
  "src/begriffe/sip-call-id.ts",
  "src/begriffe/number-denylist.ts",
  "src/begriffe/call-memory.ts",
  "src/begriffe/call-result.ts",
  "src/begriffe/inbound-bridge-state.ts",
  "src/begriffe/inbound-path-decision.ts",
  "src/begriffe/llm-provider.ts",
  "src/begriffe/anrufe.ts",
  "src/begriffe/anrufstart.ts",
  "src/utils/ergebnis-oder-null.ts",
]);
const KARTE = "tools/bausteine.json";
const WERKZEUG = "tools/nachgestellter-anruf.mjs";
const JSON_EINZUG = 2;
const AUSGABE_PUFFER = 67108864;

function git(argumente) {
  return execFileSync("git", argumente, { encoding: "utf8", maxBuffer: AUSGABE_PUFFER }).split("\n").filter(Boolean);
}

export function szenarioDateien() {
  const dateien = git(["ls-files", SZENARIO_ORDNER]).filter((pfad) => TESTDATEI.test(pfad)).sort();
  if (dateien.length === 0) throw new Error(`Keine Szenario-Datei unter ${SZENARIO_ORDNER}.`);
  return dateien;
}

function gehoertZumAnruf(karte, pfad) {
  if (ANRUF_BEGRIFFE.includes(pfad)) return true;
  const { baustein } = zuordnung(karte, pfad);
  return baustein !== undefined && ANRUF_BAUSTEINE.includes(baustein.baustein);
}

function betrifftSzenario(pfad) {
  return pfad.startsWith(SZENARIO_ORDNER) || pfad === WERKZEUG;
}

export function nachgestellterAnrufBetroffen(geaenderte, karte) {
  if (geaenderte.some((pfad) => betrifftSzenario(pfad) || gehoertZumAnruf(karte, pfad))) return true;
  const tests = geaenderte.filter((pfad) => pfad.startsWith("test/") && existsSync(pfad));
  if (tests.length === 0) return false;
  const erreicht = betroffeneTests(tests).alle;
  return erreicht.some((pfad) => pfad.startsWith(SZENARIO_ORDNER));
}

export function auswahl(basis) {
  const karte = karteAus(JSON.parse(readFileSync(KARTE, "utf8")));
  const dateien = szenarioDateien();
  const betroffen = nachgestellterAnrufBetroffen(git(["diff", "--name-only", "--no-renames", basis]), karte);
  return { betroffen, dateien: betroffen ? dateien : [] };
}

function main() {
  const { values } = parseArgs({ options: { basis: { type: "string" } } });
  if (values.basis === undefined) throw new Error("Nutzung: node tools/nachgestellter-anruf.mjs --basis <rev>");
  console.log(JSON.stringify(auswahl(values.basis), null, JSON_EINZUG));
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (fehler) {
    console.error(`Nachgestellter Anruf, Auswahl: ${String(fehler.message).split("\n")[0]}`);
    process.exitCode = 1;
  }
}
