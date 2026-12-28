import { glatt, strecke } from "./rechnen.js";

export function neueFracht([kommtAb, ganzDa, gehtAb, ganzWeg], mindestensMs) {
  let anteil = null;
  let ziel = 0;
  return {
    weiter(ms, ort, sofort) {
      ziel = strecke(ort, kommtAb, ganzDa) * (1 - strecke(ort, gehtAb, ganzWeg));
      const schritt = sofort || anteil === null ? 1 : ms / mindestensMs;
      const davor = anteil ?? 0;
      anteil = davor + Math.sign(ziel - davor) * Math.min(schritt, Math.abs(ziel - davor));
    },
    wert: () => glatt(anteil ?? 0),
    bewegtSich: () => anteil !== ziel,
  };
}
