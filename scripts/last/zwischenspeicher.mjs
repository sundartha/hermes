import { rufeAb } from "./nachbau.mjs";
import { ZWISCHENSPEICHER_KOPF } from "./nachbau-container.mjs";
import { unveraenderlicheDateien } from "./website-dateien.mjs";

const AUS_DEM_ZWISCHENSPEICHER = "HIT";

async function istGespeichert({ hermes, signal }, datei) {
  try {
    const { kopf } = await rufeAb(`${hermes}${datei}`, signal);
    return kopf.get(ZWISCHENSPEICHER_KOPF) === AUS_DEM_ZWISCHENSPEICHER;
  } catch (fehler) {
    throw new Error(`${datei} lässt sich vor der Last nicht laden (${fehler.cause?.message ?? fehler.message})`, { cause: fehler });
  }
}

async function zaehleGespeicherte(zugang, dateien) {
  let anzahl = 0;
  for (const datei of dateien) if (await istGespeichert(zugang, datei)) anzahl += 1;
  return anzahl;
}

export async function fuelleZwischenspeicher({ website, ...zugang }) {
  const dateien = unveraenderlicheDateien(website);
  await zaehleGespeicherte(zugang, dateien);
  return zaehleGespeicherte(zugang, dateien);
}
