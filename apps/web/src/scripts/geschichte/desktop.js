import { starte } from "./ablauf.js";

const geschichte = starte("desktop");

export const fuehrung = () => geschichte?.fuehrung() ?? null;
export function lassAbspielen({ gleiteZurSzene }) {
  if (geschichte) geschichte.fahreZu = gleiteZurSzene;
}
export const haltepunkte = () => geschichte?.haltepunkte() ?? [];
export const behalteRichtung = (stelle) => geschichte?.behalteRichtung(stelle);
export const setzeRichtung = (rauf) => geschichte?.setzeRichtung(rauf);
export const buehne = {
  schiebe: () => geschichte?.schiebeBuehne(),
  spiele: () => geschichte?.lies(),
  spieltOhneScrollen: (von, nach) => geschichte?.spieltOhneScrollen(von, nach) ?? false,
};
export function folge(ort) {
  if (geschichte) geschichte.ort = ort;
}
export const zeigeErneut = () => geschichte?.zeige(geschichte.stand);
