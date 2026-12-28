import { glatt, strecke } from "./rechnen.js";

export function schlussBei({ senkt }, stand, fahrt) {
  if (!senkt) return 0;
  return fahrt.direkt(stand, (halt) => glatt(strecke(halt, ...senkt.stand)), (anteil) => glatt(strecke(anteil, ...senkt.fahrt)));
}
