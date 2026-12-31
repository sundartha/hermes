import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { fuehreBefehlAus, umgebungOhneZugaenge } from "./befehl.mjs";
import { baueBericht } from "./bericht.mjs";
import { holeBestandAbbild } from "./bestand-abbild.mjs";
import { STANDARD_BESTAND, STUFEN } from "./bestand-stufen.mjs";
import { baueAb, leseSekunden, messeLast, STARTABGLEICH_FRIST_S, starteAlsProgramm, starteAufbau } from "./nachbau.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const PRODUKTION = "https://app.sundartha.com/healthz";
const PRODUKTION_FRIST_MS = 10_000;
const HTTP_OK = 200;
const GANZER_COMMIT = /^[0-9a-f]{40}$/;
const COMMIT_LINK = "https://github.com/sundartha/hermes/commit/";
const HINWEIS = "Der Nachbau misst Verhältnisse, keine absoluten Zahlen für Render.";
const ART = "vergleich";
const RUNDEN = 3;
const SEITEN = 2;
const MINDESTENS_KERNE = 4;
const KERNLISTE_AM_ENDE = /[\d,-]+$/;
const AUSGECHECKTER_STAND = /^HEAD(?:[~^@]|$)/;
const JSON_EINRUECKUNG = 2;
const OHNE_BESTAND = "ohne";
const STUFENNAMEN = Object.keys(STUFEN);
const STUFENPAARE = STUFENNAMEN.flatMap((links, stelle) => STUFENNAMEN.slice(stelle + 1).map((rechts) => [links, rechts]));
const STUFEN_JE_BESTAND = new Map([[OHNE_BESTAND, []], ...[...STUFENNAMEN.map((stufe) => [stufe]), ...STUFENPAARE].map((stufen) => [stufen.join(":"), stufen])]);
const STARTABGLEICH_FRIST = "startabgleich-frist-s";
const TAG_MS = 86_400_000;

function pruefeKerne() {
  const vorhanden = availableParallelism();
  if (vorhanden < MINDESTENS_KERNE) throw new Error(`Der Vergleich braucht mindestens ${MINDESTENS_KERNE} CPU-Kerne, damit jede Seite auf eigenen rechnet, dieser Rechner hat ${vorhanden}`);
}

function erlaubteKerne() {
  const ausgabe = execFileSync("taskset", ["--cpu-list", "--pid", String(process.pid)], { encoding: "utf8" });
  const [liste] = KERNLISTE_AM_ENDE.exec(ausgabe.trim());
  return liste.split(",").flatMap((bereich) => {
    const [erster, letzter = erster] = bereich.split("-").map(Number);
    return Array.from({ length: letzter - erster + 1 }, (_leer, stelle) => erster + stelle);
  });
}

function ersterKernImSelbenPhysischen(kern) {
  return Number.parseInt(readFileSync(`/sys/devices/system/cpu/cpu${kern}/topology/thread_siblings_list`, "utf8"), 10);
}

function bildePlaetze() {
  const kerne = erlaubteKerne()
    .map((kern) => ({ kern, physisch: ersterKernImSelbenPhysischen(kern) }))
    .sort((links, rechts) => links.physisch - rechts.physisch || links.kern - rechts.kern)
    .map(({ kern }) => kern);
  const jePlatz = Math.floor(kerne.length / SEITEN);
  return Array.from({ length: SEITEN }, (_leer, platz) => kerne.slice(platz * jePlatz, (platz + 1) * jePlatz).join(","));
}

function findeCommit(angabe, verzeichnis) {
  const { stdout, error } = spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${angabe}^{commit}`], { cwd: verzeichnis, encoding: "utf8" });
  if (error) throw error;
  return stdout.trim();
}

export function loeseAuf(angabe, verzeichnis) {
  const aufGithub = AUSGECHECKTER_STAND.test(angabe) ? "" : findeCommit(`refs/remotes/origin/${angabe}`, verzeichnis);
  const commit = aufGithub || findeCommit(angabe, verzeichnis);
  if (!commit) throw new Error(`Der Stand „${angabe}“ ist nicht auffindbar: Es gibt im Repo keinen Zweig, keinen Tag und keinen Commit auf einem Zweig oder Tag, der so heißt`);
  return commit;
}

export async function commitAusAntwort(antwort) {
  if (antwort.status !== HTTP_OK) throw new Error(`HTTP ${antwort.status}`);
  const { commit } = await antwort.json();
  if (!GANZER_COMMIT.test(commit)) throw new Error("die Antwort nennt keinen vollständigen Commit");
  return commit;
}

async function commitDerProduktion(signal) {
  try {
    const antwort = await fetch(PRODUKTION, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(PRODUKTION_FRIST_MS)]) });
    return await commitAusAntwort(antwort);
  } catch (fehler) {
    throw new Error(`Die Produktion nennt ihren Stand nicht, ${PRODUKTION} ist nicht lesbar (${fehler.message})`, { cause: fehler });
  }
}

async function bestimmeSeiten({ alt, neu, stufen }, signal) {
  const commit = loeseAuf(neu || "HEAD", WURZEL);
  if (stufen.length === SEITEN) return stufen.map((stufe) => ({ name: stufe, bezeichnung: `Seite ${stufe}`, commit, stufe }));
  const [stufe] = stufen;
  return [
    { name: "alt", bezeichnung: "alte Seite", commit: loeseAuf(alt || (await commitDerProduktion(signal)), WURZEL), stufe },
    { name: "neu", bezeichnung: "neue Seite", commit, stufe },
  ];
}

async function aufBeidenSeiten(seiten, { wobei, signal }, arbeit) {
  const abbruch = new AbortController();
  const gemeinsam = AbortSignal.any([signal, abbruch.signal]);
  const einzeln = async (seite) => {
    try {
      return await arbeit(seite, gemeinsam);
    } catch (fehler) {
      if (!gemeinsam.aborted) abbruch.abort(new Error(`Die ${seite.bezeichnung} ist ${wobei} gescheitert: ${fehler.message}`, { cause: fehler }));
      return undefined;
    }
  };
  const ergebnisse = await Promise.all(seiten.map(einzeln));
  gemeinsam.throwIfAborted();
  return ergebnisse;
}

async function installiere({ commit, verzeichnis }, signal) {
  const optionen = { env: umgebungOhneZugaenge(), signal, stdio: ["ignore", "inherit", "inherit"] };
  const { stdout: objekte } = await fuehreBefehlAus("git", ["rev-parse", "--path-format=absolute", "--git-path", "objects"], { signal, cwd: WURZEL });
  await fuehreBefehlAus("git", ["init", "--quiet", verzeichnis], { ...optionen, cwd: WURZEL });
  mkdirSync(join(verzeichnis, ".git/objects/info"), { recursive: true });
  writeFileSync(join(verzeichnis, ".git/objects/info/alternates"), objekte);
  await fuehreBefehlAus("git", ["checkout", "--quiet", "--detach", commit], { ...optionen, cwd: verzeichnis });
  await fuehreBefehlAus("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { ...optionen, cwd: verzeichnis });
}

function waehleBestandskunden(bestand, runde) {
  if (bestand === undefined) return undefined;
  const { kunden } = bestand;
  return { bereiche: [{ ab: 0, kunden }], start: Math.floor(((runde - 1) * kunden) / RUNDEN) };
}

async function messeRunden(seiten, aufbauten, { startabgleichFristS, ergebnisse, k6Befehl, signal }) {
  await aufBeidenSeiten(seiten, { wobei: "beim Installieren", signal }, installiere);
  await aufBeidenSeiten(seiten, { wobei: "beim Start", signal }, async (seite, gemeinsam) => {
    const mitBestand = seite.bestand && { abbild: seite.bestand.abbild, startabgleichFristS };
    aufbauten.set(seite, await starteAufbau({ verzeichnis: seite.verzeichnis, ...mitBestand, signal: gemeinsam }));
  });
  const plaetze = bildePlaetze();
  const runden = [];
  for (let runde = 1; runde <= RUNDEN; runde += 1) {
    const kerneJeSeite = new Map(seiten.map((seite, nummer) => [seite, plaetze[(nummer + runde - 1) % SEITEN]]));
    const messungen = await aufBeidenSeiten(seiten, { wobei: `in Runde ${runde}`, signal }, (seite, gemeinsam) =>
      messeLast(aufbauten.get(seite), { art: ART, k6Befehl, kerne: kerneJeSeite.get(seite), bestandskunden: waehleBestandskunden(seite.bestand, runde), signal: gemeinsam }),
    );
    for (const [nummer, { name }] of seiten.entries()) {
      writeFileSync(join(ergebnisse, `runde-${runde}-${name}.json`), `${JSON.stringify(messungen[nummer], null, JSON_EINRUECKUNG)}\n`);
    }
    runden.push(messungen);
    console.log(`Runde ${runde} von ${RUNDEN} ist fertig`);
  }
  return { vorher: runden.map(([links]) => links), nachher: runden.map(([, rechts]) => rechts) };
}

async function raeumeAuf(aufbauten, ordner) {
  const abbau = await Promise.allSettled([...aufbauten.values()].map(baueAb));
  await rm(ordner, { recursive: true, force: true });
  const gescheitert = abbau.find(({ status }) => status === "rejected");
  if (gescheitert) throw new Error(`Abbau gescheitert: ${gescheitert.reason.message}`, { cause: gescheitert.reason });
}

async function holeBestaende(seiten, { ordner, signal }) {
  const bestaende = new Map();
  for (const stufe of new Set(seiten.map((seite) => seite.stufe).filter(Boolean))) {
    bestaende.set(stufe, await holeBestandAbbild(stufe, { ordner: join(ordner, `bestand-${stufe}`), signal }));
  }
  return bestaende;
}

async function messe(seiten, auftrag) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-vergleich-"));
  const aufbauten = new Map();
  let bestaende;
  let messungen;
  try {
    bestaende = await holeBestaende(seiten, { ordner, signal: auftrag.signal });
    const ausgestattet = seiten.map((seite) => ({ ...seite, verzeichnis: join(ordner, seite.name), bestand: bestaende.get(seite.stufe) }));
    messungen = await messeRunden(ausgestattet, aufbauten, auftrag);
  } catch (fehler) {
    await raeumeAuf(aufbauten, ordner).catch((beimAbbau) => console.error(beimAbbau.message));
    throw fehler;
  }
  await raeumeAuf(aufbauten, ordner);
  auftrag.signal.throwIfAborted();
  return { ...messungen, bestaende };
}

const verlinkt = (commit) => `[${commit}](${COMMIT_LINK}${commit})`;

function alterVon(zeitpunkt) {
  const tage = Math.floor((Date.now() - Date.parse(zeitpunkt)) / TAG_MS);
  if (tage < 1) return "weniger als 1 Tag alt";
  return tage === 1 ? "1 Tag alt" : `${tage} Tage alt`;
}

function beschreibeBestand({ stufe, kunden, anrufe, commit, zeitpunkt }) {
  return `${stufe} (${kunden} Kunden, ${anrufe} Anrufe), ${alterVon(zeitpunkt)}, Commit ${verlinkt(commit)}`;
}

function kopfZeilen([links, rechts], bestaende) {
  const [vorher, nachher] = [...bestaende.values()].map(beschreibeBestand);
  const zeilen =
    links.stufe === rechts.stufe
      ? [`- alt (Vorher): ${verlinkt(links.commit)}`, `- neu (Nachher): ${verlinkt(rechts.commit)}`, ...(vorher ? [`- Bestand: ${vorher}`] : [])]
      : [`- Stand auf beiden Seiten: ${verlinkt(rechts.commit)}`, `- Vorher: Bestand ${vorher}`, `- Nachher: Bestand ${nachher}`];
  return ["", ...zeilen, "", HINWEIS];
}

export function waehleStufen({ alt, bestand }) {
  const stufen = STUFEN_JE_BESTAND.get(bestand || STANDARD_BESTAND);
  if (stufen === undefined) throw new Error(`Den Bestand „${bestand}“ gibt es nicht, erlaubt sind ${[...STUFEN_JE_BESTAND.keys()].join(", ")}`);
  if (stufen.length === SEITEN && alt) throw new Error(`Bei zwei Stufen (${bestand}) wird nur ein Stand gemessen: „alt“ muss leer bleiben, der Stand steht in „neu“`);
  return stufen;
}

async function vergleiche({ alt, neu, bestand, ...auftrag }, signal) {
  const stufen = waehleStufen({ alt, bestand });
  pruefeKerne();
  const seiten = await bestimmeSeiten({ alt, neu, stufen }, signal);
  console.log(`Vergleich von ${seiten.map(({ name, commit }) => `${commit} (${name})`).join(" mit ")}`);
  const { bestaende, ...messungen } = await messe(seiten, { ...auftrag, signal });
  const [, { bezeichnung }] = seiten;
  return { ...baueBericht({ ...messungen, gepaart: true, kopf: kopfZeilen(seiten, bestaende) }), neueSeite: bezeichnung };
}

function veroeffentliche(ergebnisse, markdown) {
  writeFileSync(join(ergebnisse, "bericht.md"), markdown);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
}

function leseArgumente(argumente) {
  const text = { type: "string" };
  const options = { alt: text, neu: text, bestand: text, ergebnisse: text, [STARTABGLEICH_FRIST]: { ...text, default: String(STARTABGLEICH_FRIST_S) } };
  const { values, positionals } = parseArgs({ args: argumente, options, allowPositionals: true });
  if (!values.ergebnisse) throw new Error("--ergebnisse fehlt. Aufruf: vergleich.mjs [--alt=<Stand>] [--neu=<Stand>] [--bestand=<ohne|Stufe|Stufe:Stufe>] [--startabgleich-frist-s=<Sekunden>] --ergebnisse <Ordner> [-- <k6-Befehl>]");
  const { [STARTABGLEICH_FRIST]: frist, ...angaben } = values;
  return { ...angaben, startabgleichFristS: leseSekunden(STARTABGLEICH_FRIST, frist), k6Befehl: positionals.length > 0 ? positionals : undefined };
}

async function main(argumente, signal) {
  const auftrag = leseArgumente(argumente);
  mkdirSync(auftrag.ergebnisse, { recursive: true });
  let bericht;
  try {
    bericht = await vergleiche(auftrag, signal);
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    const [ersteZeile] = grund.message.split("\n");
    veroeffentliche(auftrag.ergebnisse, `Kein Vergleich. ${ersteZeile}\n`);
    throw grund;
  }
  veroeffentliche(auftrag.ergebnisse, bericht.markdown);
  if (!bericht.ohneNeueFehler) {
    const [ersterSatz] = bericht.markdown.split("\n");
    throw new Error(`Die ${bericht.neueSeite} hat neue Fehler, oder der Vergleich kann sie nicht ausschließen. ${ersterSatz}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Vergleich", main);
