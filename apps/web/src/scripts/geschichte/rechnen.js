const DREI = 3;
const ZWEI = 2;
const AUS_STUFE = 4;

export const klemme = (wert) => Math.min(1, Math.max(0, wert));
export const strecke = (wert, von, bis) => klemme((wert - von) / (bis - von));
export const imRahmen = ([anteil, versatz], rahmenBreite) => anteil * rahmenBreite + versatz;
export const ausklang = (wert) => 1 - (1 - wert) ** AUS_STUFE;
export const glatt = (wert) => wert * wert * (DREI - ZWEI * wert);

export function spur(liste, stand, spalte = 1) {
  let nummer = 1;
  while (nummer < liste.length - 1 && liste[nummer][0] < stand) nummer += 1;
  const [von, bis] = [liste[nummer - 1], liste[nummer]];
  return von[spalte] + (bis[spalte] - von[spalte]) * glatt(strecke(stand, von[0], bis[0]));
}
