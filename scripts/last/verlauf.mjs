import { execFile } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argv, env, exit } from "node:process";
import { promisify } from "node:util";

import { api } from "../../tools/github.mjs";
import { baueBericht } from "./bericht.mjs";
import { letzteAnsteigendeStufe } from "./stress.mjs";

const starte = promisify(execFile);
const ERGEBNIS_NAME = "ergebnis.json";
const KURVE_NAME = "kapazitaetskurve.json";
const VERLAUF_NAME = "verlauf.json";
const MESSLUECKE = "messwert_fehlt:";
const HOECHSTENS_LAEUFE = 5;
const COMMIT_KURZ = 7;
const MS_JE_SEKUNDE = 1000;
const FRIST_STANDARD_MS = 120_000;
const FRIST_MS = Number(env.VERLAUF_FRIST_MS ?? FRIST_STANDARD_MS);
const REPO_ADRESSE = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
const ARTEFAKT = `lasttest-${env.ART}`;
const IST_STRESS = env.ART === "stress";
const HINWEIS_STRESS = "Die höchste Stufe ohne Engpass gilt für den ganzen Lauf, alle übrigen Zahlen gelten für die erste Stufe.";

function leseJson(ordner, name) {
  try {
    return JSON.parse(readFileSync(join(ordner, name), "utf8"));
  } catch {
    return undefined;
  }
}

function endeteNurAnMessluecke(engpass, schwellen) {
  if (Number.isFinite(engpass?.wert)) return false;
  if (schwellen === undefined) return true;
  const hieltenAlle = engpass === undefined && schwellen.length === 0;
  return !hieltenAlle && schwellen.every((grund) => grund.startsWith(MESSLUECKE));
}

function gemesseneStufe({ engpass, hoechsteStufeOhneEngpass }, kurve) {
  const letzteStufe = letzteAnsteigendeStufe(kurve ?? []);
  return endeteNurAnMessluecke(engpass, letzteStufe?.schwellen) ? null : (hoechsteStufeOhneEngpass ?? 0);
}

function leseMessung(ordner) {
  const abgelegt = leseJson(ordner, ERGEBNIS_NAME);
  if (!abgelegt?.ergebnis) return undefined;
  if (!IST_STRESS) return abgelegt;
  const hoechsteStufeOhneEngpass = gemesseneStufe(abgelegt, leseJson(ordner, KURVE_NAME));
  return { ...abgelegt, ergebnis: { ...abgelegt.ergebnis, hoechsteStufeOhneEngpass } };
}

async function fruehereLaeufe() {
  const { artifacts } = await api(`/actions/artifacts?name=${ARTEFAKT}&per_page=100`);
  const eigene = artifacts.filter(({ expired, workflow_run: lauf }) =>
    !expired && lauf.head_repository_id === lauf.repository_id && String(lauf.id) !== env.GITHUB_RUN_ID);
  const neuesteZuerst = eigene.sort((links, rechts) => Date.parse(rechts.created_at) - Date.parse(links.created_at));
  return new Set(neuesteZuerst.map(({ workflow_run: lauf }) => String(lauf.id)));
}

async function ladeHerunter(laufId, ziel, signal) {
  try {
    await starte("gh", ["run", "download", laufId, "-R", env.GITHUB_REPOSITORY, "-n", ARTEFAKT, "-D", ziel], { signal });
  } catch (fehler) {
    throw new Error(`Lauf ${laufId} nicht ladbar: ${fehler.stderr?.trim() || fehler.message}`, { cause: fehler });
  }
}

async function ladeVorgeschichte(ordner, signal) {
  const gueltige = [];
  for (const laufId of await fruehereLaeufe()) {
    if (gueltige.length === HOECHSTENS_LAEUFE) break;
    const ziel = join(ordner, laufId);
    await ladeHerunter(laufId, ziel, signal);
    const messung = leseMessung(ziel);
    if (messung && messung.ergebnis.gueltig !== false) gueltige.unshift(messung);
    else console.log(`Lauf ${laufId} zählt nicht zum Verlauf: kein gültiges Ergebnis.`);
  }
  return gueltige;
}

async function innerhalbDerFrist(arbeite) {
  const abbruch = new AbortController();
  const frist = Promise.withResolvers();
  const uhr = setTimeout(() => {
    frist.reject(new Error(`Die Frist von ${FRIST_MS / MS_JE_SEKUNDE} Sekunden ist abgelaufen`));
    abbruch.abort();
  }, FRIST_MS);
  try {
    return await Promise.race([arbeite(abbruch.signal), frist.promise]);
  } finally {
    clearTimeout(uhr);
  }
}

const kurz = (commit) => commit.slice(0, COMMIT_KURZ);

function kopfZeile(dieser, vorher) {
  const eigener = `Dieser Lauf: Commit ${kurz(dieser.commit)}`;
  const letzter = vorher.at(-1);
  if (letzter === undefined) return `${eigener}.`;
  const vergleich = `${REPO_ADRESSE}/compare/${letzter.commit}...${dieser.commit}`;
  return `${eigener}. Letzter Lauf: Commit ${kurz(letzter.commit)}. [Vergleich der Commits](${vergleich}). Gezählte frühere Läufe: ${vorher.length}.`;
}

async function baueVerlauf(dieser, ordner) {
  let vorher;
  try {
    vorher = await innerhalbDerFrist((signal) => ladeVorgeschichte(ordner, signal));
  } catch (fehler) {
    console.error(`Verlauf nicht geladen: ${fehler.message}`);
    const fehlt = fehler.message.replace(/\s+/g, " ");
    return { seite: `Der Verlauf fehlt: ${fehlt}\n\n${kopfZeile(dieser, [])}\n`, fuerDieReihe: { fehlt } };
  }
  const ergebnisse = vorher.map(({ ergebnis }) => ergebnis);
  const kopf = ["", kopfZeile(dieser, vorher), ...(IST_STRESS ? ["", HINWEIS_STRESS] : [])];
  const { markdown, kurzfassung } = baueBericht({ vorher: ergebnisse, nachher: [dieser.ergebnis], gepaart: false, kopf });
  return { seite: markdown, fuerDieReihe: { kurzfassung } };
}

const [, , ergebnisOrdner] = argv;
const dieser = leseMessung(ergebnisOrdner);
if (dieser === undefined) {
  console.log("Kein Verlauf, weil dieser Lauf kein Ergebnis hat.");
} else {
  const ordner = mkdtempSync(join(tmpdir(), "hermes-verlauf-"));
  const { seite, fuerDieReihe } = await baueVerlauf(dieser, ordner);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## Verlauf\n\n${seite}`);
  writeFileSync(join(ergebnisOrdner, VERLAUF_NAME), JSON.stringify(fuerDieReihe));
  rmSync(ordner, { recursive: true, force: true });
}
exit(0);
