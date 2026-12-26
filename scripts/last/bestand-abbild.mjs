import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const ABBILD = "bestand.dump";
const BESCHREIBUNG = "beschreibung.json";
const JSON_EINRUECKUNG = 2;

export async function schreibeBestandAbbild(ordner, { schreibe, angaben }) {
  const abbild = join(ordner, ABBILD);
  const zeitpunkt = new Date().toISOString();
  await schreibe(abbild);
  const { size: groesseBytes } = await stat(abbild);
  const beschreibung = { ...angaben, zeitpunkt, groesseBytes };
  await writeFile(join(ordner, BESCHREIBUNG), `${JSON.stringify(beschreibung, null, JSON_EINRUECKUNG)}\n`);
  return beschreibung;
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
