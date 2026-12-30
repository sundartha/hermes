const TEILE = 200;
const PUNKTE_JE_BOGEN = 3;
const ZAHLEN_JE_PUNKT = 2;
const HUNDERT = 100;
const STELLEN = 2;
const GRAD = 3;

const aufDemBogen = ([start, zug, schub, ziel], zeit) => {
  const rest = 1 - zeit;
  return start * rest ** GRAD + GRAD * rest * zeit * (zug * rest + schub * zeit) + ziel * zeit ** GRAD;
};

function punkteAus(weg) {
  const zahlen = weg.match(/-?[\d.]+/g).map(Number);
  return [...Array(zahlen.length / ZAHLEN_JE_PUNKT).keys()].map((nummer) => zahlen.slice(nummer * ZAHLEN_JE_PUNKT, (nummer + 1) * ZAHLEN_JE_PUNKT));
}

export function laengeVon(weg) {
  const punkte = punkteAus(weg);
  let laenge = 0;
  for (let anfang = 0; anfang + PUNKTE_JE_BOGEN < punkte.length; anfang += PUNKTE_JE_BOGEN) {
    const bogen = punkte.slice(anfang, anfang + PUNKTE_JE_BOGEN + 1);
    const orte = [...Array(TEILE + 1).keys()].map((teil) => [0, 1].map((achse) => aufDemBogen(bogen.map((punkt) => punkt[achse]), teil / TEILE)));
    laenge += orte.slice(1).reduce((summe, [quer, tief], teil) => summe + Math.hypot(quer - orte[teil][0], tief - orte[teil][1]), 0);
  }
  return laenge;
}

export function reiseDesZettels(hinweg, zurTaverne) {
  const weg = `${hinweg}${zurTaverne}`;
  return { weg, beiHermes: `${((HUNDERT * laengeVon(hinweg)) / laengeVon(weg)).toFixed(STELLEN)}%` };
}
