import daten from "../../../lib/startseite/fluegel.json";
import { fuehrung } from "../../geschichte/handy.js";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { knoechelplatz, neuesGleiten, zwischen } from "../fluegel/bahn.js";
import { beruehrtFenster, lassFliegen, starteFlug } from "../fluegel/flug.js";
import { mische, neuerAuftakt, neuerNamensplatz, neuerSprung } from "../fluegel/start.js";
import { erstesKlingeln } from "./klingeln.js";

const MASS = daten.handy;
const FLIEGT = "(max-width: 559.98px) and (prefers-reduced-motion: no-preference)";
const HALB = 0.5;

const fassung = document.querySelector('[data-fassung="handy"]');
const start = fassung.querySelector(".hs");
const geschichte = fassung.querySelector("[data-geschichte]");
const schutz = fassung.querySelector(".sz");
const buehne = schutz.querySelector(".sw-buehne");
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

function neuerStartflug({ logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: neuerLetzterBuchstabe() });
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });
  return (jetzt, dt) => {
    const name = { ...namensplatz(dt), luft: 0 };
    const lage = auftakt.istVorbei() ? huepfe(name, jetzt) : auftakt.fliege(name, jetzt, dt);
    return halteUnterAnmelden(lage, hoeheJeBreite);
  };
}

function neuerSchutzflug(hoeheJeBreite) {
  const gleite = neuesGleiten();
  return (dt) => {
    const { x: links, y: oben, w: breite, rot: dreh } = fuehrung();
    const abflug = oben - breite * hoeheJeBreite - MASS.schutz.abflug;
    const ankunft = buehne.getBoundingClientRect().bottom - innerHeight - MASS.schutz.ankunft;
    const weg = gleite(strecke(0, abflug, ankunft), dt);
    return zwischen({ links, oben, breite, dreh }, knoechelplatz(buehne), { weg, hoeheJeBreite });
  };
}

function abschnittDesFlugs() {
  if (geschichte.getBoundingClientRect().top > 0) return "start";
  return beruehrtFenster(schutz) ? "schutz" : "keiner";
}

function neueBahn(vorgaben) {
  const amStart = neuerStartflug(vorgaben);
  let zumSchutz = null;
  vorgaben.signal.addEventListener("abort", () => delete fassung.dataset.flug);
  return (jetzt, dt) => {
    fassung.dataset.flug = abschnittDesFlugs();
    if (fassung.dataset.flug === "schutz") {
      zumSchutz ??= neuerSchutzflug(vorgaben.hoeheJeBreite);
      return zumSchutz(dt);
    }
    zumSchutz = null;
    return amStart(jetzt, dt);
  };
}

const starte = (bild) =>
  starteFlug(bild, {
    klasse: "handyflug",
    neueBahn,
    einsetzen: (flaeche) => fassung.prepend(flaeche),
    nurBei: [start, schutz],
    ursprung: () => fassung.getBoundingClientRect(),
    teiler: MASS.teiler,
  });

Promise.all([erstesKlingeln, document.fonts.ready]).then(() => lassFliegen(fassung, { fliegt: FLIEGT, starte }));
