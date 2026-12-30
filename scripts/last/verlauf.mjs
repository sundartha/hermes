import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv, env, exit } from "node:process";

import { ladeFruehereErgebnisse, vergleichDerCommits } from "./artefakte.mjs";
import { baueBericht } from "./bericht.mjs";
import { beurteileAnstieg, GRENZEN } from "./engpass.mjs";

const ERGEBNIS_NAME = "ergebnis.json";
const KURVE_NAME = "kapazitaetskurve.json";
const VERLAUF_NAME = "verlauf.json";
const HOECHSTENS_LAEUFE = 5;
const COMMIT_KURZ = 7;
const FRIST_STANDARD_MS = 120_000;
const FRIST_MS = Number(env.VERLAUF_FRIST_MS ?? FRIST_STANDARD_MS);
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

function gemesseneStufe(kurve) {
  if (kurve === undefined) return null;
  const { ersteGrenze, luecken, hoechsteStufeOhneEngpass } = beurteileAnstieg(kurve, GRENZEN);
  const gehalten = hoechsteStufeOhneEngpass ?? 0;
  const gerissen = ersteGrenze?.stufe ?? Infinity;
  return luecken.some(({ stufe }) => stufe > gehalten && stufe < gerissen) ? null : gehalten;
}

function leseMessung(ordner) {
  const abgelegt = leseJson(ordner, ERGEBNIS_NAME);
  if (!abgelegt?.ergebnis) return undefined;
  if (!IST_STRESS) return abgelegt;
  const hoechsteStufeOhneEngpass = gemesseneStufe(leseJson(ordner, KURVE_NAME));
  return { ...abgelegt, ergebnis: { ...abgelegt.ergebnis, hoechsteStufeOhneEngpass } };
}

function leseGueltigeMessung(ordner) {
  const messung = leseMessung(ordner);
  return messung?.ergebnis.gueltig === false ? undefined : messung;
}

async function ladeVorgeschichte() {
  const neuesteZuerst = await ladeFruehereErgebnisse(ARTEFAKT, { hoechstensGezaehlt: HOECHSTENS_LAEUFE, fristMs: FRIST_MS, leseWennGezaehlt: leseGueltigeMessung });
  return neuesteZuerst.reverse();
}

const kurz = (commit) => commit.slice(0, COMMIT_KURZ);

function kopfZeile(dieser, vorher) {
  const eigener = `Dieser Lauf: Commit ${kurz(dieser.commit)}`;
  const letzter = vorher.at(-1);
  if (letzter === undefined) return `${eigener}.`;
  return `${eigener}. Letzter Lauf: Commit ${kurz(letzter.commit)}. ${vergleichDerCommits(letzter.commit, dieser.commit)}. Gezählte frühere Läufe: ${vorher.length}.`;
}

async function baueVerlauf(dieser) {
  let vorher;
  try {
    vorher = await ladeVorgeschichte();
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
  const { seite, fuerDieReihe } = await baueVerlauf(dieser);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## Verlauf\n\n${seite}`);
  writeFileSync(join(ergebnisOrdner, VERLAUF_NAME), JSON.stringify(fuerDieReihe));
}
exit(0);
