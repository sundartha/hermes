const DREI = 3;
const ZWEI = 2;
const AUS_STUFE = 4;

export const klemme = (wert) => Math.min(1, Math.max(0, wert));
export const strecke = (wert, von, bis) => klemme((wert - von) / (bis - von));
export const imRahmen = ([anteil, versatz], rahmenBreite) => anteil * rahmenBreite + versatz;
export const ausklang = (wert) => 1 - (1 - wert) ** AUS_STUFE;
export const glatt = (wert) => wert * wert * (DREI - ZWEI * wert);
export const imTaktDerFahrt = (spanne) => (anteil) => glatt(strecke(Math.sqrt(anteil), ...spanne));

function gefaelleBei(liste, nummer, spalte) {
  if (nummer === 0 || nummer === liste.length - 1) return 0;
  const [davor, hier, danach] = [liste[nummer - 1], liste[nummer], liste[nummer + 1]];
  const [dauerDavor, dauerDanach] = [hier[0] - davor[0], danach[0] - hier[0]];
  const [zuvor, weiter] = [(hier[spalte] - davor[spalte]) / dauerDavor, (danach[spalte] - hier[spalte]) / dauerDanach];
  if (!(zuvor * weiter > 0)) return 0;
  const [gewichtDavor, gewichtDanach] = [ZWEI * dauerDanach + dauerDavor, dauerDanach + ZWEI * dauerDavor];
  return (gewichtDavor + gewichtDanach) / (gewichtDavor / zuvor + gewichtDanach / weiter);
}

export function ohneHalt(liste, stand, spalte = 1) {
  let nummer = 1;
  while (nummer < liste.length - 1 && liste[nummer][0] < stand) nummer += 1;
  const [von, bis] = [liste[nummer - 1], liste[nummer]];
  const dauer = bis[0] - von[0];
  const anteil = strecke(stand, von[0], bis[0]);
  const rest = 1 - anteil;
  const schwung = gefaelleBei(liste, nummer - 1, spalte) * rest - gefaelleBei(liste, nummer, spalte) * anteil;
  return von[spalte] + (bis[spalte] - von[spalte]) * glatt(anteil) + dauer * anteil * rest * schwung;
}

export function spur(liste, stand, spalte = 1) {
  let nummer = 1;
  while (nummer < liste.length - 1 && liste[nummer][0] < stand) nummer += 1;
  const [von, bis] = [liste[nummer - 1], liste[nummer]];
  return von[spalte] + (bis[spalte] - von[spalte]) * glatt(strecke(stand, von[0], bis[0]));
}
