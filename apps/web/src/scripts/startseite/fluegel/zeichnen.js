import daten from "../../../lib/startseite/fluegel.json";
import { glatt, strecke } from "../../geschichte/rechnen.js";

const MASS = daten.zeichnung;
const ECKEN = 3;
const BEIDE_SEITEN = 2;

function neueKnoten(breite, hoehe) {
  const wurzel = [MASS.wurzel[0] * breite, MASS.wurzel[1] * hoehe];
  const orte = [];
  for (let zeile = 0; zeile <= MASS.zeilen; zeile += 1) {
    for (let spalte = 0; spalte <= MASS.spalten; spalte += 1) orte.push([(spalte / MASS.spalten) * breite, (zeile / MASS.zeilen) * hoehe]);
  }
  const arme = orte.map(([links, oben]) => [links - wurzel[0], oben - wurzel[1]]);
  const reichweite = Math.max(...arme.map((arm) => Math.hypot(...arm))) * MASS.reichweite;
  return arme.map((arm, nummer) => {
    const abstand = Math.min(1, Math.hypot(...arm) / reichweite);
    return { ort: orte[nummer], arm, wurzel, gewicht: abstand ** MASS.steife, spitze: glatt(strecke(abstand, MASS.spitzeAb, 1)) };
  });
}

function neueDreiecke() {
  const jeZeile = MASS.spalten + 1;
  const dreiecke = [];
  for (let zeile = 0; zeile < MASS.zeilen; zeile += 1) {
    for (let spalte = 0; spalte < MASS.spalten; spalte += 1) {
      const obenLinks = zeile * jeZeile + spalte;
      const [obenRechts, untenLinks] = [obenLinks + 1, obenLinks + jeZeile];
      const untenRechts = untenLinks + 1;
      dreiecke.push({ ecken: [obenLinks, obenRechts, untenRechts], quer: [obenLinks, obenRechts], tief: [obenRechts, untenRechts] });
      dreiecke.push({ ecken: [obenLinks, untenRechts, untenLinks], quer: [untenLinks, untenRechts], tief: [obenLinks, untenLinks] });
    }
  }
  return dreiecke;
}

function verforme({ arm, wurzel, gewicht, spitze }, { schlag, biegung, stauchung, spitzen }) {
  const { winkel } = MASS;
  const drehung = schlag * winkel.schlag * gewicht + biegung * winkel.biegung * gewicht * gewicht + spitzen * winkel.spitzen * spitze;
  const laenge = Math.max(MASS.stauchungMin, 1 - stauchung * MASS.stauchung * gewicht);
  const [cos, sin] = [Math.cos(drehung) * laenge, Math.sin(drehung) * laenge];
  return [wurzel[0] + arm[0] * cos - arm[1] * sin, wurzel[1] + arm[0] * sin + arm[1] * cos];
}

function schneideAus(stift, punkte) {
  const mitte = [0, 1].map((achse) => punkte.reduce((summe, punkt) => summe + punkt[achse], 0) / ECKEN);
  stift.beginPath();
  for (const punkt of punkte) {
    const weg = [punkt[0] - mitte[0], punkt[1] - mitte[1]];
    const weiter = 1 + MASS.naht / (Math.hypot(...weg) || 1);
    stift.lineTo(MASS.rand + mitte[0] + weg[0] * weiter, MASS.rand + mitte[1] + weg[1] * weiter);
  }
  stift.closePath();
  stift.clip();
}

function neueFlaeche(breite, hoehe) {
  const flaeche = document.createElement("canvas");
  flaeche.width = breite + BEIDE_SEITEN * MASS.rand;
  flaeche.height = hoehe + BEIDE_SEITEN * MASS.rand;
  return flaeche;
}

export function neueZeichnung(bild) {
  const { naturalWidth: breite, naturalHeight: hoehe } = bild;
  const [zelleBreit, zelleHoch] = [breite / MASS.spalten, hoehe / MASS.zeilen];
  const fuss = [MASS.rand + MASS.fuss[0] * breite, MASS.rand + MASS.fuss[1] * hoehe];
  const knoten = neueKnoten(breite, hoehe);
  const dreiecke = neueDreiecke();
  const flaeche = neueFlaeche(breite, hoehe);
  const ohneSchatten = neueFlaeche(breite, hoehe);
  const stift = flaeche.getContext("2d");
  const vorstift = ohneSchatten.getContext("2d");

  const zeichneDreieck = ({ ecken, quer, tief }, punkte) => {
    const je = ([von, bis], achse, zelle) => (punkte[bis][achse] - punkte[von][achse]) / zelle;
    const [ort, ziel] = [knoten[ecken[0]].ort, punkte[ecken[0]]];
    const [querX, querY] = [0, 1].map((achse) => je(quer, achse, zelleBreit));
    const [tiefX, tiefY] = [0, 1].map((achse) => je(tief, achse, zelleHoch));
    const versatz = [ziel[0] - querX * ort[0] - tiefX * ort[1], ziel[1] - querY * ort[0] - tiefY * ort[1]];
    const [linkeZelle, obereZelle] = knoten[Math.min(...ecken)].ort;
    const links = Math.max(0, linkeZelle - MASS.bildrand);
    const oben = Math.max(0, obereZelle - MASS.bildrand);
    const ausschnitt = [links, oben, Math.min(breite, linkeZelle + zelleBreit + MASS.bildrand) - links, Math.min(hoehe, obereZelle + zelleHoch + MASS.bildrand) - oben];
    vorstift.save();
    schneideAus(vorstift, ecken.map((ecke) => punkte[ecke]));
    vorstift.setTransform(querX, querY, tiefX, tiefY, versatz[0] + MASS.rand, versatz[1] + MASS.rand);
    vorstift.drawImage(bild, ...ausschnitt, ...ausschnitt);
    vorstift.restore();
  };

  const zeichne = (stellung, { quer, tief, unschaerfe, deckkraft }) => {
    const punkte = knoten.map((einer) => verforme(einer, stellung));
    vorstift.clearRect(0, 0, flaeche.width, flaeche.height);
    dreiecke.forEach((dreieck) => zeichneDreieck(dreieck, punkte));
    stift.clearRect(0, 0, flaeche.width, flaeche.height);
    stift.shadowColor = `rgb(0 0 0 / ${deckkraft})`;
    stift.shadowOffsetX = quer;
    stift.shadowOffsetY = tief;
    stift.shadowBlur = unschaerfe;
    stift.drawImage(ohneSchatten, 0, 0);
  };

  return { breite, flaeche, fuss, zeichne };
}
