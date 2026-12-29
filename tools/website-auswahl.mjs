import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const WEBSITE = "apps/web/";
const IMMER = [WEBSITE, ".github/", "package.json", "package-lock.json"];
const TESTLAUF = "test/testbaenke-run.mjs";
const WERKZEUG = "tools/website-auswahl.mjs";
export const NENNT_DATEIEN = /\.(?:[cm]?[jt]s|[jt]sx|astro|json|css|html)$/;
const TYPESCRIPT = /\.[cm]?ts$/;
const GENANNT = /(?<=["'`]|url\()[^"'`()\s?#]+(?=[^"'`()\s]*["'`)])/g;
const JSON_EINZUG = 2;
const AUSGABE_PUFFER = 67108864;

function gehoertImmerDazu(pfad) {
  return IMMER.some((eintrag) => (eintrag.endsWith("/") ? pfad.startsWith(eintrag) : pfad === eintrag));
}

function ordnerVon(pfade) {
  const ordner = new Set();
  for (const pfad of pfade) {
    for (let eltern = posix.dirname(pfad); eltern.includes("/"); eltern = posix.dirname(eltern)) ordner.add(eltern);
  }
  return ordner;
}

export function genannteNamen(quelltext) {
  return [...new Set(quelltext.match(GENANNT))];
}

function genanntePfade(datei, text) {
  const quelltext = TYPESCRIPT.test(datei) ? stripTypeScriptTypes(text) : text;
  const wurzeln = datei.startsWith(WEBSITE) ? [posix.dirname(datei), WEBSITE, "."] : [posix.dirname(datei)];
  return genannteNamen(quelltext).flatMap((name) => wurzeln.map((wurzel) => posix.join(wurzel, name).replace(/\/$/, "")));
}

export function websiteAuswahl({ pfade, lies, geaenderte }) {
  const vorhanden = new Set(pfade);
  const bekannt = new Set([...pfade, ...geaenderte]);
  const ordner = ordnerVon(bekannt);
  const ganzeOrdner = new Set();
  const erreicht = new Set([...pfade.filter((pfad) => pfad.startsWith(WEBSITE)), TESTLAUF, WERKZEUG]);
  for (const datei of erreicht) {
    if (!vorhanden.has(datei) || !NENNT_DATEIEN.test(datei)) continue;
    for (const pfad of genanntePfade(datei, lies(datei))) {
      if (bekannt.has(pfad)) erreicht.add(pfad);
      else if (datei.startsWith(WEBSITE) && ordner.has(pfad)) ganzeOrdner.add(`${pfad}/`);
    }
  }
  for (const pfad of bekannt) {
    if ([...ganzeOrdner].some((genannt) => pfad.startsWith(genannt))) erreicht.add(pfad);
  }
  const einzeln = [...erreicht].filter((pfad) => !gehoertImmerDazu(pfad)).sort();
  return {
    betroffen: geaenderte.some((pfad) => gehoertImmerDazu(pfad) || erreicht.has(pfad)),
    dateien: [...IMMER, ...einzeln].map((pfad) => `/${pfad}`),
  };
}

function git(...argumente) {
  return execFileSync("git", argumente, { encoding: "utf8", maxBuffer: AUSGABE_PUFFER }).split("\0").filter(Boolean);
}

export function standGegen(basis) {
  return {
    pfade: git("ls-files", "-z"),
    lies: (pfad) => readFileSync(pfad, "utf8"),
    geaenderte: git("diff", "--name-only", "--no-renames", "-z", basis, "--"),
  };
}

function main() {
  const { values } = parseArgs({ options: { basis: { type: "string" } } });
  if (values.basis === undefined) throw new Error("Nutzung: node tools/website-auswahl.mjs --basis <rev>");
  console.log(JSON.stringify(websiteAuswahl(standGegen(values.basis)), null, JSON_EINZUG));
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (fehler) {
    console.error(`Website-Auswahl: ${String(fehler.message).split("\n")[0]}`);
    process.exitCode = 1;
  }
}
