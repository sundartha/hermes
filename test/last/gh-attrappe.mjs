import { once } from "node:events";
import { appendFileSync, cpSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { parseArgs } from "node:util";

const SEITE_STANDARD = 30;
const SEITE_HOECHSTENS = 100;
const ARTEFAKTE_PFAD = /^\/?repos\/[^/]+\/[^/]+\/actions\/artifacts$/;

const [, , auftragDatei, ...argumente] = process.argv;
const { verhalten, artefakte = [], ordner, mitschrift } = JSON.parse(readFileSync(auftragDatei, "utf8"));
const text = { type: "string" };
const { values, positionals } = parseArgs({
  args: argumente,
  options: {
    name: { ...text, short: "n" },
    dir: { ...text, short: "D" },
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

async function bleibStumm() {
  const offen = createServer().listen(0, "127.0.0.1");
  await once(offen, "close");
}

function listeArtefakte(adresse) {
  const { pathname, searchParams } = new URL(adresse, "https://api.github.com/");
  if (!ARTEFAKTE_PFAD.test(pathname)) scheitere(`gh: Not Found (HTTP 404), die Attrappe kennt ${pathname} nicht`);
  for (const feld of [...(values.field ?? []), ...(values["raw-field"] ?? [])]) searchParams.set(...feld.split(/=(.*)/s).slice(0, 2));
  const passend = artefakte.filter(({ name }) => !searchParams.has("name") || name === searchParams.get("name"));
  const jeSeite = Math.min(Number(searchParams.get("per_page") ?? SEITE_STANDARD), SEITE_HOECHSTENS);
  const seite = (nummer) => ({ total_count: passend.length, artifacts: passend.slice((nummer - 1) * jeSeite, nummer * jeSeite) });
  if (!values.paginate) return console.log(JSON.stringify(seite(Number(searchParams.get("page") ?? 1))));
  const seiten = Array.from({ length: Math.max(1, Math.ceil(passend.length / jeSeite)) }, (_leer, stelle) => seite(stelle + 1));
  return console.log(values.slurp ? JSON.stringify(seiten) : seiten.map((eine) => JSON.stringify(eine)).join(""));
}

async function ladeArtefakt(lauf) {
  const treffer = artefakte.find(({ name, expired, workflow_run: { id } }) => !expired && name === values.name && String(id) === lauf);
  if (!treffer) scheitere("no valid artifacts found to download");
  appendFileSync(mitschrift, `${JSON.stringify({ was: "geladen", lauf: Number(lauf), name: values.name })}\n`);
  if (verhalten === "bricht beim Laden ab") scheitere("error downloading bestand-S1: unexpected EOF");
  cpSync(ordner, values.dir ?? ".", { recursive: true });
  if (verhalten !== "beendet den Vergleich beim Laden") return;
  process.kill(process.ppid, "SIGTERM");
  await bleibStumm();
}

appendFileSync(mitschrift, `${JSON.stringify({ was: "aufruf", argumente })}\n`);
const [befehl, zweites, drittes] = positionals;
if (verhalten === "antwortet nicht") scheitere("error connecting to api.github.com");
else if (verhalten === "meldet eine Störung") scheitere("gh: Bad Gateway (HTTP 502)");
else if (verhalten === "bleibt stumm") await bleibStumm();
else if (befehl === "api") listeArtefakte(zweites);
else if (befehl === "run" && zweites === "download") await ladeArtefakt(drittes);
else scheitere(`die Attrappe kennt gh ${positionals.join(" ")} nicht`);
