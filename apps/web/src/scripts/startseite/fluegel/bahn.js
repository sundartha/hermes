import daten from "../../../lib/startseite/fluegel.json";
import { klemme, strecke } from "../../geschichte/rechnen.js";
import { halteUnterAnmelden, schriftVon } from "./decke.js";
import { mische, naehere, neuerAuftakt, neuerNamensplatz, neuerSprung } from "./start.js";
import { amRandEntlang, hebtFruehAb, hereingeflogen, hinterDemRand } from "./randflug.js";

const MASS = daten.bahn;
const VOR_DEN_STATIONEN = 2;
const [, FUSS_HOEHE] = daten.zeichnung.fuss;
const HALB = 0.5;
const HALBKREIS_GRAD = 180;
const HOCHKANT_WIE_IN_SCHUTZ_CSS = "(max-aspect-ratio: 1/1)";

function nebenDemNamen(name, anrufer) {
  const box = schriftVon(name);
  const schrift = parseFloat(getComputedStyle(name).fontSize);
  const { quer, hoch } = MASS.name.sitz[anrufer];
  return [box.right + quer * schrift, box.top + hoch * schrift];
}

const abschnittVon = (fassung, stellen) => fassung.querySelector(stellen.map(({ an }) => an).join(", ")).closest("section");

const sichtbareStelle = (fassung, stellen) =>
  stellen.map((stelle) => ({ ...stelle, element: fassung.querySelector(stelle.an) })).find(({ element }) => element?.getClientRects().length > 0);

const ohnePlatz = (abschnitt) => ({ links: hinterDemRand(1), oben: abschnitt.getBoundingClientRect().top, breite: 1, dreh: 0, luft: 0 });

function platzDesBildes(bild, dreh) {
  const { left, right, top, bottom } = bild.getBoundingClientRect();
  const bisZumFuss = (FUSS_HOEHE - HALB) * bild.offsetHeight;
  const winkel = (dreh * Math.PI) / HALBKREIS_GRAD;
  return {
    links: (left + right) * HALB - Math.sin(winkel) * bisZumFuss,
    oben: (top + bottom) * HALB + Math.cos(winkel) * bisZumFuss,
    breite: bild.offsetWidth,
    dreh,
    luft: 0,
  };
}

function platzAn(fassung, stellen) {
  const stelle = sichtbareStelle(fassung, stellen);
  if (!stelle) return ohnePlatz(abschnittVon(fassung, stellen));
  const { element, quer, hoch, wieBild, dreh: drehDesBildes } = stelle;
  if (wieBild) return platzDesBildes(element, drehDesBildes);
  const platz = matchMedia(HOCHKANT_WIE_IN_SCHUTZ_CSS).matches ? hoch : quer;
  const box = element.getBoundingClientRect();
  const { ueber = 0, dreh, luft } = platz;
  const freiDarueber = box.top - element.closest("section").getBoundingClientRect().top;
  const breite = Math.min(box.width * platz.breite, ueber > 0 ? freiDarueber * MASS.breiteJeFreierHoehe : Infinity);
  return { links: box.left + box.width * platz.quer, oben: box.top + box.height * platz.hoch - ueber * breite, breite, dreh, luft };
}

const platzInDerGeschichte = (fuehrung) => ({ links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot, luft: fuehrung.luft });

function anteilImFenster(abschnitt) {
  const { top } = abschnitt.getBoundingClientRect();
  const nochZuScrollen = document.documentElement.scrollHeight - innerHeight - scrollY;
  const amSeitenende = Math.max(0, top - nochZuScrollen);
  return klemme((innerHeight - top) / Math.max(1, innerHeight - amSeitenende));
}

function neuerWeg(abschnitte) {
  let weg = null;
  return (dt) => {
    const ziel = abschnitte.reduce((summe, abschnitt) => summe + anteilImFenster(abschnitt), 0);
    weg = mische(weg ?? ziel, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    const etappe = Math.min(abschnitte.length - 1, Math.floor(weg));
    return { etappe, anteil: weg - etappe, gescrollt: klemme(ziel - etappe) };
  };
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: nebenDemNamen });
  const abschnitte = MASS.stationen.map((stellen) => abschnittVon(fassung, stellen));
  const geschichte = fassung.querySelector("[data-geschichte]");
  const weiter = neuerWeg([geschichte, ...abschnitte]);
  const station = (nummer) => ({ lage: platzAn(fassung, MASS.stationen[nummer]), abschnitt: abschnitte[nummer] });
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });

  return (jetzt, dt, fuehrung) => {
    const { etappe, anteil, gescrollt } = weiter(dt);
    const amNamen = huepfe({ ...namensplatz(jetzt), luft: 0 }, jetzt);
    if (!auftakt.istVorbei()) return halteUnterAnmelden(auftakt.fliege(amNamen, jetzt), hoeheJeBreite);
    if (etappe >= VOR_DEN_STATIONEN) return amRandEntlang(station(etappe - VOR_DEN_STATIONEN), station(etappe - VOR_DEN_STATIONEN + 1), hebtFruehAb(anteil, gescrollt));
    const nebenDemKopf = halteUnterAnmelden(amNamen, hoeheJeBreite);
    if (!fuehrung || (etappe === 0 && anteil < HALB && nebenDemKopf.oben > 0)) return nebenDemKopf;
    const inDerGeschichte = platzInDerGeschichte(fuehrung);
    if (etappe === 0) return hereingeflogen(inDerGeschichte, strecke(anteil, HALB, 1), -nebenDemKopf.oben);
    return amRandEntlang({ lage: inDerGeschichte, abschnitt: geschichte }, station(0), hebtFruehAb(anteil, gescrollt));
  };
}
