import { folgeBenutzung } from "./benutzung.js";

const ZIELE = "#kauf :is(input, button:not(#applePayPruefung), .knopf, #zahlungsfeld)";
const RECHTS_IST_PLATZ = "#anderesKonto, #email, #zahlungsfeld, #gutscheinEinloesen, #gutscheinEntfernen";

const NEIGUNG = { logo: -8, links: 6, rechts: 10, unterwegs: 24 };
const HALB = 0.5;
const BREITEN_NEBEN_DEM_ZIEL = { links: 1.2, rechts: 1 };
const BREITEN_BIS_ZUM_RAND = 0.85;

const SCHEITEL = 0.55;
const BOGEN = { mindestens: 18, jePixelWeg: 0.12, hoechstens: 70 };
const DAUER_MS = { mindestens: 420, jePixelWeg: 0.6, hoechstens: 900 };
const mitDemWeg = ({ mindestens, jePixelWeg, hoechstens }, weg) => Math.min(hoechstens, mindestens + weg * jePixelWeg);

const flieger = document.querySelector(".flieger");
const nest = document.querySelector(".saal .marke img");
const spalte = document.querySelector(".zahlen");
const darfFliegen = matchMedia("(min-width: 1001px) and (prefers-reduced-motion: no-preference)");

let benutzt = null;
let sitz = nest;
let platz = null;
let flug = null;
let folgt = false;

function sichtfeld() {
  const { top, bottom } = spalte.getBoundingClientRect();
  return { oben: Math.max(top, 0), unten: Math.min(bottom, innerHeight) };
}

function istZuSehen(element) {
  const { top, bottom } = element.getBoundingClientRect();
  const { oben, unten } = sichtfeld();
  return bottom > oben && top < unten;
}

function platzImLogo() {
  const { left, top, width, height } = nest.getBoundingClientRect();
  return { links: left + width * HALB, oben: top + height * HALB, neigung: NEIGUNG.logo };
}

function platzAn(element) {
  if (element === nest) return platzImLogo();
  const { left, right, top, bottom } = element.getBoundingClientRect();
  const breite = flieger.offsetWidth;
  const bisZumRand = breite * BREITEN_BIS_ZUM_RAND;
  const { oben, unten } = sichtfeld();
  const sichtbareMitte = (Math.max(top, oben) + Math.min(bottom, unten)) * HALB;
  const hoehe = Math.max(oben + bisZumRand, Math.min(unten - bisZumRand, sichtbareMitte));
  if (element.matches(RECHTS_IST_PLATZ)) return { links: right + breite * BREITEN_NEBEN_DEM_ZIEL.rechts, oben: hoehe, neigung: NEIGUNG.rechts };
  return { links: left - breite * BREITEN_NEBEN_DEM_ZIEL.links, oben: hoehe, neigung: NEIGUNG.links };
}

function setzeAuf(neuerPlatz) {
  platz = neuerPlatz;
  flieger.style.translate = `calc(${platz.links}px - 50%) calc(${platz.oben}px - 50%)`;
  flieger.style.transform = `rotate(${platz.neigung}deg)`;
}

function hebeAb() {
  flieger.hidden = false;
  nest.classList.add("unterwegs");
  setzeAuf(platzAn(nest));
}

function sitzeImLogo() {
  flug?.cancel();
  flug = null;
  sitz = nest;
  flieger.hidden = true;
  nest.classList.remove("unterwegs");
}

function fliegeZu(element) {
  if (flieger.hidden) hebeAb();
  const vorher = platz;
  const haltung = getComputedStyle(flieger).transform;
  const { e: schonVersetztLinks, f: schonVersetztOben } = new DOMMatrix(haltung);
  flug?.cancel();
  sitz = element;
  setzeAuf(platzAn(element));
  const zurueck = { links: vorher.links - platz.links, oben: vorher.oben - platz.oben };
  const start = { links: zurueck.links + schonVersetztLinks, oben: zurueck.oben + schonVersetztOben };
  const weg = Math.hypot(start.links, start.oben);
  const scheitel = { links: start.links * HALB, oben: Math.min(start.oben, 0) - mitDemWeg(BOGEN, weg) };
  const neigung = start.links < 0 ? NEIGUNG.unterwegs : -NEIGUNG.unterwegs;
  const abstandZumPlatzSchrumpft = [
    { transform: `translate(${zurueck.links}px, ${zurueck.oben}px) ${haltung}` },
    { transform: `translate(${scheitel.links}px, ${scheitel.oben}px) rotate(${neigung}deg)`, offset: SCHEITEL },
    { transform: `translate(0px, 0px) rotate(${platz.neigung}deg)` },
  ];
  flug = flieger.animate(abstandZumPlatzSchrumpft, { duration: mitDemWeg(DAUER_MS, weg), easing: "cubic-bezier(.45, 0, .2, 1)" });
}

function gewuenschterSitz() {
  return benutzt && istZuSehen(benutzt) ? benutzt : nest;
}

function folge() {
  folgt = darfFliegen.matches;
  if (!folgt) return sitzeImLogo();
  const wunsch = gewuenschterSitz();
  if (wunsch !== sitz) fliegeZu(wunsch);
  const fliegt = flug?.playState === "running";
  flieger.classList.toggle("fliegt", fliegt);
  if (sitz !== nest || fliegt) setzeAuf(platzAn(sitz));
  else sitzeImLogo();
  folgt = benutzt !== null || sitz !== nest || fliegt;
  if (folgt) requestAnimationFrame(folge);
}

function beginneZuFolgen() {
  if (!folgt && benutzt) folge();
}

folgeBenutzung(ZIELE, {
  benutzt: (ziel) => {
    benutzt = ziel;
    beginneZuFolgen();
  },
  ruhe: () => {
    benutzt = null;
  },
});
darfFliegen.addEventListener("change", beginneZuFolgen);
