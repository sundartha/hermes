import daten from "../../../lib/startseite/fluegel.json";
import { glatt } from "../../geschichte/rechnen.js";
import { bogenBei, mische } from "./start.js";

const { umweg: MASS } = daten.bahn;
const { spannweite: SPANNE, gewicht: GEWICHT } = MASS;
const HALB = 0.5;
const VIERTEL = 0.25;

export const geradeausBei = (ab, an, anteil) => ({
  links: mische(ab.links, an.links, glatt(anteil)),
  oben: mische(ab.oben, an.oben, glatt(anteil)) + MASS.senke * innerHeight * bogenBei(anteil),
  breite: ab.breite * (an.breite / ab.breite) ** glatt(anteil),
});

const schritteBis = (anzahl) => [...Array(anzahl + 1).keys()].map((schritt) => schritt / anzahl);

const mitAbstand = (box) => ({
  links: box.links - MASS.abstand.quer,
  rechts: box.rechts + MASS.abstand.quer,
  oben: box.oben - MASS.abstand.tief,
  unten: box.unten + MASS.abstand.tief,
  gewicht: box.gewicht,
});

function verdeckt({ links, oben, breite }, hindernisse) {
  const von = links - SPANNE.links * breite;
  const bis = links + SPANNE.rechts * breite;
  const kopf = oben - SPANNE.oben * breite;
  const fuss = oben + SPANNE.unten * breite;
  const flaeche = (bis - von) * (fuss - kopf);
  let summe = 0;
  for (const box of hindernisse) {
    const quer = Math.min(bis, box.rechts) - Math.max(von, box.links);
    const tief = Math.min(fuss, box.unten) - Math.max(kopf, box.oben);
    if (quer > 0 && tief > 0) summe += box.gewicht * (HALB + (quer * tief) / flaeche);
  }
  return summe;
}

function orteBei(anteil, { ab, an, hindernisse, ganz, fenster }) {
  const mitte = geradeausBei(ab, an, anteil);
  if (anteil === 0 || anteil === 1) return [{ links: mitte.links, groesse: 1, kosten: 0 }];
  const hochgerollt = (1 - anteil) * ganz;
  const kleinste = Math.min(1, MASS.mindestens / mitte.breite);
  return MASS.groessen.flatMap((stufe) => {
    const groesse = Math.max(kleinste, stufe);
    const breite = mitte.breite * groesse;
    const [von, bis] = [SPANNE.links * breite, fenster - SPANNE.rechts * breite];
    return schritteBis(MASS.spalten).map((spalte) => {
      const links = mische(von, bis, spalte);
      const oben = Math.max(mitte.oben, SPANNE.oben * breite);
      const kosten = verdeckt({ links, oben: oben - hochgerollt, breite }, hindernisse) + GEWICHT.kleiner * (1 - groesse) + (GEWICHT.abseits * Math.abs(links - mitte.links)) / fenster;
      return { links, groesse, kosten };
    });
  });
}

function besterVorgaenger(ort, vorher, fenster) {
  const jeFenster = MASS.schritte / fenster;
  let bester = null;
  let kleinste = Infinity;
  for (const davor of vorher) {
    const quer = (ort.links - davor.links) * jeFenster;
    const wachsen = (ort.groesse - davor.groesse) * MASS.schritte;
    const summe = davor.summe + GEWICHT.weg * quer * quer + GEWICHT.wachsen * wachsen * wachsen;
    if (summe >= kleinste) continue;
    kleinste = summe;
    bester = davor;
  }
  return { ...ort, davor: bester, summe: kleinste + ort.kosten };
}

function glaette(werte) {
  let glatte = werte;
  for (let runde = 0; runde < MASS.glaetten; runde += 1) {
    const [vorher, letzter] = [glatte, glatte.length - 1];
    glatte = vorher.map((wert, nummer) => (nummer === 0 || nummer === letzter ? wert : HALB * wert + VIERTEL * (vorher[nummer - 1] + vorher[nummer + 1])));
  }
  return glatte;
}

export function planeUmweg(auftrag) {
  const flug = { ...auftrag, hindernisse: auftrag.hindernisse.map(mitAbstand) };
  const anteile = schritteBis(MASS.schritte);
  let orte = orteBei(0, flug).map((ort) => ({ ...ort, summe: 0, davor: null }));
  for (const anteil of anteile.slice(1)) orte = orteBei(anteil, flug).map((ort) => besterVorgaenger(ort, orte, flug.fenster));
  const weg = [];
  for (let ort = orte[0]; ort; ort = ort.davor) weg.unshift(ort);
  const versatz = glaette(weg.map(({ links }, nummer) => links - geradeausBei(flug.ab, flug.an, anteile[nummer]).links));
  const groesse = glaette(weg.map((ort) => ort.groesse));
  return (anteil) => {
    const stelle = Math.min(MASS.schritte - 1, Math.floor(anteil * MASS.schritte));
    return [versatz, groesse].map((werte) => mische(werte[stelle], werte[stelle + 1], anteil * MASS.schritte - stelle));
  };
}
