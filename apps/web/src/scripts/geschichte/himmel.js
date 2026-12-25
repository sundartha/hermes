import { glatt, strecke } from "./rechnen.js";

const SONNE_UNTER_DER_UHR = 6.7;

export function neuerHimmel({ lage: { sonne, mond }, mass, uhr, rahmen }) {
  let obersteSonne = 0;
  const quer = ([anteil, versatz]) => anteil * mass.breite + versatz;
  return {
    messe() {
      obersteSonne = (uhr.offsetTop + uhr.offsetHeight - rahmen.offsetTop) / mass.em + SONNE_UNTER_DER_UHR;
    },
    sonneBei(lauf) {
      const [von, bis] = sonne.x.map(quer);
      const zug = strecke(lauf, ...sonne.zug);
      const bahn = Math.sin(Math.PI * (sonne.start + sonne.bogen * lauf));
      return [von + (bis - von) * (sonne.weich ? glatt(zug) : zug), Math.max(obersteSonne, mass.hoehe + sonne.tief - bahn * sonne.hub)];
    },
    mondBei: (auf) => [quer(mond.x), mond.y + mond.hub * (1 - auf)],
  };
}
