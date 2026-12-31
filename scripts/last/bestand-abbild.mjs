import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { eigeneNeuesteZuerst, ladeArtefakt, REPO } from "./artefakte.mjs";
import { fuehreBefehlAus } from "./befehl.mjs";

const ABBILD = "bestand.dump";
const BESCHREIBUNG = "beschreibung.json";
const JSON_EINRUECKUNG = 2;
const ZWEIG = "master";
const JE_SEITE = 100;
const LISTE_FRIST_S = 30;
const LADEN_FRIST_S = 900;
const MS_JE_SEKUNDE = 1000;

export async function schreibeBestandAbbild(ordner, { schreibe, angaben }) {
  const abbild = join(ordner, ABBILD);
  const zeitpunkt = new Date().toISOString();
  await schreibe(abbild);
  const { size: groesseBytes } = await stat(abbild);
  const beschreibung = { ...angaben, zeitpunkt, groesseBytes };
  await writeFile(join(ordner, BESCHREIBUNG), `${JSON.stringify(beschreibung, null, JSON_EINRUECKUNG)}\n`);
  return beschreibung;
}

export async function findeAbbildIn(ordner) {
  const abbild = join(ordner, ABBILD);
  try {
    await access(abbild);
  } catch (fehler) {
    throw new Error(`In ${ordner} fehlt ${ABBILD}`, { cause: fehler });
  }
  return abbild;
}

export async function nurFertigImZiel(angabe, fuelle) {
  const ziel = resolve(angabe);
  await mkdir(ziel, { recursive: true });
  if ((await readdir(ziel)).length > 0) throw new Error(`Der Zielordner ${ziel} ist nicht leer`);
  const unfertig = await mkdtemp(`${ziel}-unfertig-`);
  try {
    const ergebnis = await fuelle(unfertig);
    await rename(unfertig, ziel);
    return ergebnis;
  } finally {
    await rm(unfertig, { recursive: true, force: true });
  }
}

async function mitFrist(fristS, signal, arbeit) {
  const frist = AbortSignal.timeout(fristS * MS_JE_SEKUNDE);
  try {
    return await arbeit(AbortSignal.any([signal, frist]));
  } catch (fehler) {
    throw frist.aborted ? new Error(`keine Antwort in ${fristS} s`, { cause: fehler }) : fehler;
  }
}

async function listeArtefakte(name, signal) {
  const alle = [];
  for (let seite = 1; ; seite += 1) {
    const pfad = `repos/${REPO}/actions/artifacts?name=${name}&per_page=${JE_SEITE}&page=${seite}`;
    const { stdout } = await mitFrist(LISTE_FRIST_S, signal, (abbruch) => fuehreBefehlAus("gh", ["api", pfad], { signal: abbruch }));
    const { artifacts } = JSON.parse(stdout);
    alle.push(...artifacts);
    if (artifacts.length < JE_SEITE) return alle;
  }
}

async function ueberGithub(was, arbeit) {
  try {
    return await arbeit();
  } catch (fehler) {
    throw new Error(`${was} von GitHub gescheitert (${fehler.message})`, { cause: fehler });
  }
}

export function neuestesVonMaster(artefakte) {
  return eigeneNeuesteZuerst(artefakte).find(({ workflow_run: lauf }) => lauf.head_branch === ZWEIG);
}

export async function holeBestandAbbild(stufe, { ordner, signal }) {
  const name = `bestand-${stufe}`;
  const artefakte = await ueberGithub(`Abfrage der Abbilder ${stufe}`, () => listeArtefakte(name, signal));
  const neuestes = neuestesVonMaster(artefakte);
  if (neuestes === undefined) throw new Error(`Es gibt kein Abbild ${stufe}: Zuerst muss der Ablauf „Bestand“ für ${stufe} auf ${ZWEIG} laufen`);
  return ueberGithub(`Laden des Abbilds ${stufe}`, async () => {
    await mitFrist(LADEN_FRIST_S, signal, (abbruch) => ladeArtefakt(neuestes.workflow_run.id, { name, ordner, signal: abbruch }));
    return { ...JSON.parse(await readFile(join(ordner, BESCHREIBUNG), "utf8")), abbild: join(ordner, ABBILD) };
  });
}
