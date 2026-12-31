import daten from "../../../lib/startseite/fluegel.json";
import { merkbar } from "../../geschichte/masse.js";
import { klemme } from "../../geschichte/rechnen.js";
import { halteUnterDemKopf, schriftVon } from "./decke.js";
import { mische, naehere, neuerAuftakt, neuerNamensplatz, neuerSprung, schriftgroesse } from "./start.js";
import { hinterDemRand, neuerWechselflug, wechselVon } from "./randflug.js";

const MASS = daten.bahn;
const VOR_DEN_STATIONEN = 2;
const [, FUSS_HOEHE] = daten.zeichnung.fuss;
const HALB = 0.5;
const HALBKREIS_GRAD = 180;
const HOCHKANT_WIE_IN_SCHUTZ_CSS = "(max-aspect-ratio: 5/4)";

function nebenDemNamen(name, anrufer) {
  const box = schriftVon(name);
  const schrift = schriftgroesse(name);
  const { quer, hoch } = MASS.name.sitz[anrufer];
  return [box.right + quer * schrift, box.top + hoch * schrift];
}

const abschnittVon = (fassung, stellen) => fassung.querySelector(stellen.map(({ an }) => an).join(", ")).closest("section");

const sichtbareStelle = (fassung, stellen) =>
  stellen.filter(({ fenster }) => !fenster || matchMedia(fenster).matches).map((stelle) => ({ ...stelle, element: fassung.querySelector(stelle.an) })).find(({ element }) => element?.getClientRects().length > 0);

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

function platzDraussen(abschnitt) {
  const { breite, hoehe, dreh } = MASS.draussen;
  const eigene = breite * innerWidth;
  return { links: hinterDemRand(eigene), oben: abschnitt.getBoundingClientRect().top + hoehe * innerHeight, breite: eigene, dreh, luft: 0 };
}

const platzAn = merkbar((fassung, stellen, abschnitt) => {
  const stelle = sichtbareStelle(fassung, stellen);
  if (!stelle) return platzDraussen(abschnitt);
  const { element, quer, hoch, wieBild, dreh: drehDesBildes } = stelle;
  if (wieBild) return platzDesBildes(element, drehDesBildes);
  const platz = matchMedia(HOCHKANT_WIE_IN_SCHUTZ_CSS).matches ? hoch : quer;
  const box = element.getBoundingClientRect();
  const { ueber = 0, dreh, luft } = platz;
  const freiDarueber = box.top - element.closest("section").getBoundingClientRect().top;
  const breite = Math.min(box.width * platz.breite, ueber > 0 ? freiDarueber * MASS.breiteJeFreierHoehe : Infinity);
  return { links: box.left + box.width * platz.quer, oben: box.top + box.height * platz.hoch - ueber * breite, breite, dreh, luft };
});

const platzInDerGeschichte = (fuehrung) => ({ links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot, luft: fuehrung.luft });

function anteilImFenster(vorher, abschnitt) {
  const { weg, rest } = wechselVon(vorher, abschnitt);
  return klemme(1 - rest / weg);
}

function neuerWeg(abschnitte) {
  const letzteEtappe = abschnitte.slice(1).length - 1;
  let weg = null;
  return (dt) => {
    const ziel = abschnitte.slice(1).reduce((summe, abschnitt, davor) => summe + anteilImFenster(abschnitte[davor], abschnitt), 0);
    weg = mische(weg ?? ziel, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    const stand = weg + Math.max(-MASS.vorlauf, Math.min(MASS.vorlauf, ziel - weg));
    const etappe = Math.min(letzteEtappe, Math.floor(stand));
    return { etappe, anteil: stand - etappe };
  };
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: nebenDemNamen });
  const abschnitte = MASS.stationen.map((stellen) => abschnittVon(fassung, stellen));
  const geschichte = fassung.querySelector("[data-geschichte]");
  const titel = geschichte.querySelector('[data-teil="titel"]');
  const start = fassung.querySelector("[data-anrufer]").closest("section");
  const weiter = neuerWeg([start, geschichte, ...abschnitte]);
  const station = (nummer) => ({ lage: platzAn(fassung, MASS.stationen[nummer], abschnitte[nummer]), abschnitt: abschnitte[nummer] });
  const wechsle = neuerWechselflug();
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });

  return (jetzt, dt, fuehrung) => {
    const { etappe, anteil } = weiter(dt);
    const amNamen = huepfe({ ...namensplatz(jetzt), luft: 0 }, jetzt);
    if (!auftakt.istVorbei()) return halteUnterDemKopf(auftakt.fliege(amNamen, jetzt), hoeheJeBreite);
    if (etappe >= VOR_DEN_STATIONEN) return wechsle(station(etappe - VOR_DEN_STATIONEN), station(etappe - VOR_DEN_STATIONEN + 1), anteil);
    const nebenDemKopf = halteUnterDemKopf(amNamen, hoeheJeBreite);
    if (!fuehrung || anteil + etappe === 0) return nebenDemKopf;
    const inDerGeschichte = { lage: platzInDerGeschichte(fuehrung), abschnitt: geschichte };
    if (etappe === 0) return wechsle({ lage: nebenDemKopf, abschnitt: start, ruhe: "vomStart" }, { ...inDerGeschichte, zuSehen: titel }, anteil);
    return wechsle({ ...inDerGeschichte, darfHinaus: true }, station(0), anteil);
  };
}
