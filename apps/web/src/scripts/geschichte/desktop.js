import { starte } from "./ablauf.js";

const geschichte = starte("desktop");

export const fuehrung = () => geschichte?.fuehrung() ?? null;
export function lassAbspielen({ gleiteZurSzene }) {
  if (geschichte) geschichte.fahreZu = gleiteZurSzene;
}
export const haltepunkte = () => geschichte?.haltepunkte() ?? [];
export const behalteRichtung = () => geschichte?.behalteRichtung();
export const schiebeBuehne = () => geschichte?.schiebeBuehne();
export const zeigeErneut = () => geschichte?.zeige(geschichte.stand);
