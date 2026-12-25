import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme } from "../../geschichte/rechnen.js";
import { lassFliegen, starteFlug } from "../fluegel/flug.js";
import { mische, neuerAuftakt, neuerNamensplatz, neuerSprung } from "../fluegel/start.js";
import { erstesKlingeln } from "./klingeln.js";

const MASS = daten.handy;
const FLIEGT = "(max-width: 559.98px) and (prefers-reduced-motion: no-preference)";
const HALB = 0.5;

const fassung = document.querySelector('[data-fassung="handy"]');
const anmelden = document.querySelector(".kopf .k-text");

function messeLetztenBuchstaben(name) {
  const stil = getComputedStyle(name);
  const stift = document.createElement("canvas").getContext("2d");
  stift.font = `${stil.fontStyle} ${stil.fontWeight} ${stil.fontSize} ${stil.fontFamily}`;
  const mass = stift.measureText(name.textContent.at(-1));
  const tinte = mass.actualBoundingBoxLeft + mass.actualBoundingBoxRight;
  const anfang = parseFloat(stil.paddingRight) + (parseFloat(stil.letterSpacing) || 0) + mass.width + mass.actualBoundingBoxLeft;
  return {
    vonRechts: anfang - MASS.name.aufDemBuchstaben * tinte,
    vonMitte: (mass.fontBoundingBoxAscent - mass.fontBoundingBoxDescent) * HALB - mass.actualBoundingBoxAscent,
  };
}

function neuerLetzterBuchstabe() {
  let gemessen = null;
  let stand = null;
  return (name) => {
    const box = name.getBoundingClientRect();
    const jetzt = `${name.textContent} ${getComputedStyle(name).fontSize}`;
    if (jetzt !== stand) gemessen = messeLetztenBuchstaben(name);
    stand = jetzt;
    return [box.right - gemessen.vonRechts, (box.top + box.bottom) * HALB + gemessen.vonMitte - MASS.name.ueberDerSchrift];
  };
}

function schriftVonAnmelden() {
  const zeile = document.createRange();
  zeile.selectNodeContents(anmelden);
  return zeile.getBoundingClientRect();
}

function halteUnterAnmelden(lage, hoeheJeBreite) {
  const { decke } = MASS;
  const schrift = schriftVonAnmelden();
  const nah = glatt(klemme((lage.links + decke.breite * lage.breite - schrift.left + decke.links) / decke.uebergang));
  const groesserImFlug = 1 + daten.flug.groesser * lage.luft;
  const breite = lage.breite / mische(1, groesserImFlug, nah);
  const hoehe = breite * groesserImFlug * hoeheJeBreite * decke.hoeheUeberFuss;
  const unterDerSeitenkante = Math.max(lage.oben, hoehe - decke.seitenrand - scrollY);
  const [sitzend, dazu] = decke.abstand;
  const unterDerSchrift = Math.max(unterDerSeitenkante, schrift.bottom + sitzend + dazu * lage.luft + hoehe);
  return { ...lage, breite, oben: mische(unterDerSeitenkante, unterDerSchrift, nah) };
}

function neueBahn({ logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: neuerLetzterBuchstabe() });
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });
  return (jetzt, dt) => {
    const name = { ...namensplatz(dt), luft: 0 };
    const lage = auftakt.istVorbei() ? huepfe(name, jetzt) : auftakt.fliege(name, jetzt, dt);
    return halteUnterAnmelden(lage, hoeheJeBreite);
  };
}

const starte = (bild) =>
  starteFlug(bild, {
    klasse: "handyflug",
    neueBahn,
    einsetzen: (flaeche) => fassung.prepend(flaeche),
    nurBei: fassung.querySelector(".hs"),
    ursprung: () => fassung.getBoundingClientRect(),
    teiler: MASS.teiler,
  });

Promise.all([erstesKlingeln, document.fonts.ready]).then(() => lassFliegen(fassung, { fliegt: FLIEGT, starte }));
