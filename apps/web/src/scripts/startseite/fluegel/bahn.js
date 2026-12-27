import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { halteUnterAnmelden, schriftVon } from "./decke.js";
import { bogenBei, luftBei, mische, naehere, neuerAuftakt, neuerNamensplatz, neuerSprung } from "./start.js";

const MASS = daten.bahn;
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

function sichtbareStelle(fassung, stellen) {
  const vorhanden = stellen.map((stelle) => ({ ...stelle, element: fassung.querySelector(stelle.an) })).filter(({ element }) => element);
  return vorhanden.find(({ element }) => element.getClientRects().length > 0) ?? vorhanden[0];
}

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
  const { element, quer, hoch, wieBild, dreh: drehDesBildes } = sichtbareStelle(fassung, stellen);
  if (wieBild) return platzDesBildes(element, drehDesBildes);
  const platz = matchMedia(HOCHKANT_WIE_IN_SCHUTZ_CSS).matches ? hoch : quer;
  const box = element.getBoundingClientRect();
  const { ueber = 0, dreh, luft } = platz;
  const breite = box.width * platz.breite;
  return { links: box.left + box.width * platz.quer, oben: box.top + box.height * platz.hoch - ueber * breite, breite, dreh, luft };
}

const platzInDerGeschichte = (fuehrung) => ({ links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot, luft: fuehrung.luft });

function neuesGleiten() {
  let weg = null;
  return (ziel, dt) => {
    weg = mische(weg ?? ziel, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    return weg;
  };
}

function anteilImFenster(abschnitt) {
  const { top } = abschnitt.getBoundingClientRect();
  const nochZuScrollen = document.documentElement.scrollHeight - innerHeight - scrollY;
  const amSeitenende = Math.max(0, top - nochZuScrollen);
  return klemme((innerHeight - top) / Math.max(1, innerHeight - amSeitenende));
}

function neuerWechsel(abschnitt) {
  const gleite = neuesGleiten();
  return (dt) => {
    const weg = gleite(anteilImFenster(abschnitt), dt);
    return { angekommen: weg > HALB, draussen: 1 - Math.abs(weg - HALB) / HALB };
  };
}

function vomRand(lage, draussen) {
  const { rand } = MASS;
  const anteil = glatt(strecke(draussen, rand.ab, 1));
  const bisHinaus = innerWidth - lage.links + rand.dahinter * lage.breite;
  return {
    ...lage,
    links: lage.links + anteil * bisHinaus,
    oben: lage.oben - bogenBei(anteil) * rand.bogen * lage.breite,
    luft: Math.max(lage.luft, luftBei(anteil * HALB)),
  };
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: nebenDemNamen });
  const zurGeschichte = neuerWechsel(fassung.querySelector("[data-geschichte]"));
  const wechsel = MASS.stationen.map((stellen) => neuerWechsel(abschnittVon(fassung, stellen)));
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });

  return (jetzt, dt, fuehrung) => {
    const geschichte = zurGeschichte(dt);
    const stationen = wechsel.map((lies) => lies(dt));
    const letzte = stationen.findLastIndex(({ angekommen }) => angekommen);
    const zurNaechsten = stationen[letzte + 1]?.draussen ?? 0;
    const amNamen = huepfe({ ...namensplatz(jetzt), luft: 0 }, jetzt);
    if (!auftakt.istVorbei()) return halteUnterAnmelden(auftakt.fliege(amNamen, jetzt), hoeheJeBreite);
    if (letzte >= 0) return vomRand(platzAn(fassung, MASS.stationen[letzte]), Math.max(stationen[letzte].draussen, zurNaechsten));
    if (geschichte.angekommen && fuehrung) return vomRand(platzInDerGeschichte(fuehrung), Math.max(geschichte.draussen, zurNaechsten));
    return halteUnterAnmelden(amNamen, hoeheJeBreite);
  };
}
