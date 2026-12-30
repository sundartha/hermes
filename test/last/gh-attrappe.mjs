import { once } from "node:events";
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { starteElternwaechterPerPpid } from "../gemeinsam/elternwaechter.mjs";
import { lasseFristAblaufenFallsVerlangt } from "../gemeinsam/frist-im-kind.mjs";

const SEITE_STANDARD = 30;
const SEITE_HOECHSTENS = 100;
const ARTEFAKTE_PFAD = /^\/?repos\/[^/]+\/[^/]+\/actions\/artifacts$/;
const REPOSITORY = "sundartha/hermes";

const { GH_TOKEN, GITHUB_TOKEN, TEST_ARTEFAKTE_DATEI, TEST_LAUF_TOKEN } = process.env;
const liesJson = (datei) => JSON.parse(readFileSync(datei, "utf8"));

function ausDerUmgebung() {
  return { eintraege: liesJson(TEST_ARTEFAKTE_DATEI), argumente: process.argv.slice(2), token: TEST_LAUF_TOKEN };
}

function ausDemAuftrag() {
  const [, , auftragDatei, ...argumente] = process.argv;
  const { verhalten, artefakte = [], ordner, ordnerJeName = {}, mitschrift, token } = liesJson(auftragDatei);
  return { verhalten, mitschrift, argumente, token, eintraege: artefakte.map((artefakt) => ({ artefakt, ordner: ordnerJeName[artefakt.name] ?? ordner })) };
}

const { verhalten, eintraege, mitschrift, argumente, token } = TEST_ARTEFAKTE_DATEI ? ausDerUmgebung() : ausDemAuftrag();
const text = { type: "string" };
const { values, positionals } = parseArgs({
  args: argumente,
  options: {
    name: { ...text, short: "n" },
    dir: { ...text, short: "D", default: "." },
    repo: { ...text, short: "R" },
    method: { ...text, short: "X" },
    header: { ...text, short: "H", multiple: true },
    field: { ...text, short: "F", multiple: true },
    "raw-field": { ...text, short: "f", multiple: true },
    paginate: { type: "boolean" },
    slurp: { type: "boolean" },
  },
  allowPositionals: true,
});

function scheitere(meldung) {
  console.error(meldung);
  process.exit(1);
}

function schreibeMit(eintrag) {
  if (mitschrift) appendFileSync(mitschrift, `${JSON.stringify(eintrag)}\n`);
}

async function bleibStumm() {
  const offen = createServer().listen(0, "127.0.0.1");
  await once(offen, "close");
}

function listeArtefakte(adresse) {
  const { pathname, searchParams } = new URL(adresse, "https://api.github.com/");
  if (!ARTEFAKTE_PFAD.test(pathname)) scheitere(`gh: Not Found (HTTP 404), die Attrappe kennt ${pathname} nicht`);
  for (const feld of [...(values.field ?? []), ...(values["raw-field"] ?? [])]) searchParams.set(...feld.split(/=(.*)/s).slice(0, 2));
  const passend = eintraege.map(({ artefakt }) => artefakt).filter(({ name }) => !searchParams.has("name") || name === searchParams.get("name"));
  const jeSeite = Math.min(Number(searchParams.get("per_page") ?? SEITE_STANDARD), SEITE_HOECHSTENS);
  const seite = (nummer) => ({ total_count: passend.length, artifacts: passend.slice((nummer - 1) * jeSeite, nummer * jeSeite) });
  if (!values.paginate) return console.log(JSON.stringify(seite(Number(searchParams.get("page") ?? 1))));
  const seiten = Array.from({ length: Math.max(1, Math.ceil(passend.length / jeSeite)) }, (_leer, stelle) => seite(stelle + 1));
  return console.log(values.slurp ? JSON.stringify(seiten) : seiten.map((eine) => JSON.stringify(eine)).join(""));
}

function legeAb({ ordner, dateien = {} }) {
  if (ordner) cpSync(ordner, values.dir, { recursive: true });
  mkdirSync(values.dir, { recursive: true });
  for (const [datei, inhalt] of Object.entries(dateien)) writeFileSync(join(values.dir, datei), inhalt, { flag: "wx" });
}

async function ladeArtefakt(lauf) {
  if (values.repo !== REPOSITORY) scheitere("HTTP 404: Not Found");
  const treffer = eintraege.find(({ artefakt }) => !artefakt.expired && artefakt.name === values.name && String(artefakt.workflow_run.id) === lauf);
  if (!treffer) scheitere("no valid artifacts found to download");
  schreibeMit({ was: "geladen", lauf: Number(lauf), name: values.name });
  if (verhalten === "bricht beim Laden ab") scheitere(`error downloading ${values.name}: unexpected EOF`);
  if (treffer.download === "scheitert") scheitere(`error downloading ${values.name}: HTTP 502`);
  if (treffer.download === "hängt") {
    starteElternwaechterPerPpid(process.ppid);
    lasseFristAblaufenFallsVerlangt(process.ppid);
    await bleibStumm();
  }
  legeAb(treffer);
  if (verhalten !== "beendet den Vergleich beim Laden") return;
  process.kill(process.ppid, "SIGTERM");
  await bleibStumm();
}

schreibeMit({ was: "aufruf", argumente });
const [befehl, zweites, drittes] = positionals;
if (verhalten === "antwortet nicht") scheitere("error connecting to api.github.com");
else if (verhalten === "meldet eine Störung") scheitere("gh: Bad Gateway (HTTP 502)");
else if (verhalten === "bleibt stumm") await bleibStumm();
else if (token && (GH_TOKEN || GITHUB_TOKEN) !== token) scheitere("HTTP 401: Bad credentials");
else if (befehl === "api") listeArtefakte(zweites);
else if (befehl === "run" && zweites === "download") await ladeArtefakt(drittes);
else scheitere(`die Attrappe kennt gh ${positionals.join(" ")} nicht`);
