import { glatt, strecke } from "./rechnen.js";

export function schlussBei({ senkt }, stand, fahrt) {
  if (!senkt) return 0;
  return fahrt.direkt(stand, (halt) => glatt(strecke(halt, ...senkt.stand)), (anteil) => glatt(strecke(anteil, ...senkt.fahrt)));
}

export function schlusssatzBei({ schluss, schlussInDerFahrt }, stand, fahrt) {
  return fahrt.direkt(stand, (halt) => strecke(halt, ...schluss), (anteil) => strecke(anteil, ...schlussInDerFahrt));
}
