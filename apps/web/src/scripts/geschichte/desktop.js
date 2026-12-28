import { starte } from "./ablauf.js";

const SZENENWECHSEL_MS = 2400;
const geschichte = starte("desktop");

export const fuehrung = () => geschichte?.fuehrung() ?? null;
export function lassAbspielen({ gleiteZurSzene }) {
  if (geschichte) geschichte.fahreZu = (nummer) => gleiteZurSzene(nummer, SZENENWECHSEL_MS);
}
export const haltepunkte = () => geschichte?.haltepunkte() ?? [];
export const zeigeErneut = () => geschichte?.zeige(geschichte.stand);
