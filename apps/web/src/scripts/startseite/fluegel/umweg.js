import daten from "../../../lib/startseite/fluegel.json";
import { glatt } from "../../geschichte/rechnen.js";
import { bogenBei, mische } from "./start.js";

const { umweg: MASS } = daten.bahn;
const { spannweite: SPANNE, gewicht: GEWICHT } = MASS;
const HALB = 0.5;
const VIERTEL = 0.25;
const HALBKREIS_GRAD = 180;

const rechtsBei = (dreh) => SPANNE.rechts + SPANNE.oben * Math.sin((dreh * Math.PI) / HALBKREIS_GRAD);

export const geradeausBei = (ab, an, anteil) => ({
  links: mische(ab.links, an.links, glatt(anteil)),
  oben: mische(ab.oben, an.oben, glatt(anteil)) + MASS.senke * innerHeight * bogenBei(anteil),
  breite: ab.breite * (an.breite / ab.breite) ** glatt(anteil),
});

export const hoeheBei = ({ oben, breite }, { groesse, anteil }) => oben - HALB * (SPANNE.oben - SPANNE.unten) * breite * (1 - groesse) * (1 - glatt(anteil));

const ragtHinaus = ({ links, breite, dreh }, fenster) => [Math.max(0, SPANNE.links * breite - links), Math.max(0, links + rechtsBei(dreh) * breite - fenster)];

export function randBei(anteil, breite, { ab, an, fenster }) {
  const [amAnfang, amEnde] = [ragtHinaus(ab, fenster), ragtHinaus(an, fenster)];
  const [nochAmAnfang, schonAmEnde] = [1 - glatt(anteil), glatt(anteil)].map((naehe) => naehe ** MASS.randErstAmPlatz);
  const [linksHinaus, rechtsHinaus] = amAnfang.map((wert, seite) => wert * nochAmAnfang + amEnde[seite] * schonAmEnde);
  return [SPANNE.links * breite - linksHinaus, fenster - rechtsBei(mische(ab.dreh, an.dreh, anteil)) * breite + rechtsHinaus];
}

export const nachDraussen = (breite, dreh, hinaus) => hinaus * (SPANNE.links + rechtsBei(dreh)) * breite;

const schritteBis = (anzahl) => [...Array(anzahl + 1).keys()].map((schritt) => schritt / anzahl);

const mitAbstand = (box) => ({
  links: box.links - MASS.abstand.quer,
  rechts: box.rechts + MASS.abstand.quer,
  oben: box.oben - MASS.abstand.tief,
  unten: box.unten + MASS.abstand.tief,
  art: box.art,
});

function verdeckt({ links, oben, breite, dreh }, hindernisse) {
  const von = links - SPANNE.links * breite;
  const bis = links + rechtsBei(dreh) * breite;
  const kopf = oben - SPANNE.oben * breite;
  const fuss = oben + SPANNE.unten * breite;
  const flaeche = (bis - von) * (fuss - kopf);
  let schrift = 0;
  let figur = 0;
  for (const box of hindernisse) {
    const quer = Math.min(bis, box.rechts) - Math.max(von, box.links);
    const tief = Math.min(fuss, box.unten) - Math.max(kopf, box.oben);
    if (quer <= 0 || tief <= 0) continue;
    const anteil = HALB + (quer * tief) / flaeche;
    if (box.art === "figur") figur = Math.max(figur, anteil);
    else schrift += anteil;
  }
  return GEWICHT.schrift * schrift + GEWICHT.figur * figur;
}

function orteBei(anteil, { ab, an, hindernisse, ganz, fenster, darfHinaus }) {
  const mitte = geradeausBei(ab, an, anteil);
  if (anteil === 0 || anteil === 1) return [{ links: mitte.links, groesse: 1, hinaus: 0, kosten: 0 }];
  const hochgerollt = (1 - anteil) * ganz;
  const dreh = mische(ab.dreh, an.dreh, anteil);
  const kleinste = Math.min(1, Math.min(MASS.mindestens, ab.breite, an.breite) / mitte.breite);
  return MASS.groessen.flatMap((stufe) => {
    const groesse = Math.max(kleinste, stufe);
    const breite = mitte.breite * groesse;
    const [von, bis] = randBei(anteil, breite, { ab, an, fenster });
    const drinnen = schritteBis(MASS.spalten).map((spalte) => [mische(von, bis, spalte), 0]);
    const draussen = darfHinaus ? [[bis + nachDraussen(breite, dreh, 1), 1]] : [];
    return [...drinnen, ...draussen].map(([links, hinaus]) => {
      const oben = Math.max(hoeheBei(mitte, { groesse, anteil }), SPANNE.oben * breite);
      const kosten = verdeckt({ links, oben: oben - hochgerollt, breite, dreh }, hindernisse) + GEWICHT.hinaus * hinaus + GEWICHT.kleiner * (1 - groesse) + (GEWICHT.abseits * Math.abs(links - mitte.links)) / fenster;
      return { links, groesse, hinaus, kosten };
    });
  });
}

function besterVorgaenger(ort, vorher, { fenster, ruhe }) {
  const jeFenster = MASS.schritte / fenster;
  let bester = null;
  let kleinste = Infinity;
  for (const davor of vorher) {
    const quer = (ort.links - davor.links) * jeFenster;
    const wachsen = (ort.groesse - davor.groesse) * MASS.schritte;
    const summe = davor.summe + ruhe.weg * quer * quer + GEWICHT.wachsen * wachsen * wachsen + GEWICHT.ueberDenRand * Math.abs(ort.hinaus - davor.hinaus);
    if (summe >= kleinste) continue;
    kleinste = summe;
    bester = davor;
  }
  return { ...ort, davor: bester, summe: kleinste + ort.kosten };
}

function glaette(werte, runden) {
  let glatte = werte;
  for (let runde = 0; runde < runden; runde += 1) {
    const [vorher, letzter] = [glatte, glatte.length - 1];
    glatte = vorher.map((wert, nummer) => (nummer === 0 || nummer === letzter ? wert : HALB * wert + VIERTEL * (vorher[nummer - 1] + vorher[nummer + 1])));
  }
  return glatte;
}

export function planeUmweg(auftrag) {
  const flug = { ...auftrag, hindernisse: auftrag.hindernisse.map(mitAbstand) };
  const anteile = schritteBis(MASS.schritte);
  let orte = orteBei(0, flug).map((ort) => ({ ...ort, summe: 0, davor: null }));
  for (const anteil of anteile.slice(1)) orte = orteBei(anteil, flug).map((ort) => besterVorgaenger(ort, orte, flug));
  const weg = [];
  for (let ort = orte[0]; ort; ort = ort.davor) weg.unshift(ort);
  const versatz = glaette(weg.map(({ links }, nummer) => links - geradeausBei(flug.ab, flug.an, anteile[nummer]).links), flug.ruhe.glaetten);
  const [groesse, hinaus] = ["groesse", "hinaus"].map((art) => glaette(weg.map((ort) => ort[art]), flug.ruhe.glaetten));
  return (anteil) => {
    const stelle = Math.min(MASS.schritte - 1, Math.floor(anteil * MASS.schritte));
    return [versatz, groesse, hinaus].map((werte) => mische(werte[stelle], werte[stelle + 1], anteil * MASS.schritte - stelle));
  };
}
