import { hole } from "./nachbau.mjs";
import { unveraenderlicheDateien } from "./website-dateien.mjs";

export async function fuelleZwischenspeicher({ hermes, website, signal }) {
  for (const datei of unveraenderlicheDateien(website)) {
    try {
      await hole(`${hermes}${datei}`, signal);
    } catch (fehler) {
      throw new Error(`${datei} lässt sich vor der Last nicht laden (${fehler.cause?.message ?? fehler.message})`, { cause: fehler });
    }
  }
}
