import daten from "../../../lib/startseite/fluegel.json";
import { neuerSchlag } from "./schlag.js";
import { naehere } from "./start.js";
import { neueZeichnung } from "./zeichnen.js";

const MASS = daten.flug;
const SEKUNDE_MS = 1000;
const HALBKREIS_GRAD = 180;
const ZIFFERN = 3;
const AM_FENSTER = () => ({ left: 0, top: 0 });

export function beruehrtFenster(element) {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom >= 0 && top <= innerHeight;
}

const begrenze = (wert, grenze) => Math.max(-grenze, Math.min(grenze, wert));

function neuesTempo() {
  let zuletzt = null;
  let gesamt = 0;
  let quer = 0;
  return ({ links, oben }, dt) => {
    const [vorLinks, vorOben] = zuletzt ?? [links, oben];
    zuletzt = [links, oben];
    if (dt === 0) return { gesamt, quer };
    const [querJetzt, tiefJetzt] = [(links - vorLinks) / dt, (oben - vorOben) / dt];
    const anteil = naehere(dt, MASS.traegheit);
    gesamt += (Math.min(MASS.tempoMax, Math.hypot(querJetzt, tiefJetzt)) - gesamt) * anteil;
    quer += (begrenze(querJetzt, MASS.querMax) - quer) * anteil;
    return { gesamt, quer };
  };
}

function schattenBei({ breite, dreh, luft, seite }, massstab) {
  const { schatten } = MASS;
  const mass = Math.max(schatten.min, Math.min(schatten.max, breite / schatten.breite));
  const [quer, tief, deckkraft] = [schatten.quer, schatten.tief, schatten.deckkraft].map(([sitzend, dazu]) => sitzend + dazu * luft);
  const winkel = (-dreh * Math.PI) / HALBKREIS_GRAD;
  const [cos, sin] = [Math.cos(winkel), Math.sin(winkel)].map((wert) => (wert * mass) / massstab);
  return { quer: Math.sign(seite) * (quer * cos - tief * sin), tief: quer * sin + tief * cos, unschaerfe: (schatten.unschaerfe * luft) / massstab, deckkraft };
}

function schwebe(lage, { stellung, tempo, jetzt }) {
  const { luft, breite } = lage;
  const { dauer, hoehe } = MASS.schweben;
  return {
    luft,
    links: lage.links,
    oben: lage.oben - stellung.auftrieb * breite * MASS.auftrieb + luft * Math.sin(jetzt / dauer) * hoehe,
    dreh: lage.dreh + luft * begrenze(tempo.quer * MASS.neigungJeTempo, MASS.neigungMax) + MASS.neigungWippen * stellung.wippt,
    breite,
    seite: lage.seite ?? 1,
    gezeigt: breite * (1 + MASS.groesser * luft),
  };
}

export function starteFlug(bild, { klasse, neueBahn, einsetzen, nurBei = [document.documentElement], ursprung = AM_FENSTER, teiler = 1, nachSetzen = () => {} }) {
  const { classList } = document.documentElement;
  const abbruch = new AbortController();
  const { breite, flaeche, fuss, zeichne } = neueZeichnung(bild, teiler);
  const hoeheJeBreite = bild.naturalHeight / bild.naturalWidth;
  const bahn = neueBahn({
    logo: document.querySelector(".kopf .marke img"),
    hoeheJeBreite,
    beimAbheben: () => classList.add(`${klasse}-los`),
    signal: abbruch.signal,
  });
  const schlage = neuerSchlag();
  const miss = neuesTempo();
  let zuletzt = performance.now();
  let nummer = 0;
  let naechstes = null;

  const setze = ({ links, oben, dreh, seite }, massstab) => {
    const { left, top } = ursprung();
    flaeche.style.transform = `translate(${links - left - fuss[0]}px, ${oben - top - fuss[1]}px) rotate(${dreh}deg) scale(${massstab * seite}, ${massstab})`;
  };
  const istImFenster = ({ oben, gezeigt }) => oben > -gezeigt && oben - (1 + hoeheJeBreite) * gezeigt < innerHeight;

  const zeige = (jetzt) => {
    naechstes = nurBei.some(beruehrtFenster) ? requestAnimationFrame(zeige) : null;
    const dt = Math.max(0, Math.min(MASS.maxDt, (jetzt - zuletzt) / SEKUNDE_MS));
    zuletzt = jetzt;
    const lage = bahn(jetzt, dt);
    const tempo = miss(lage, dt);
    const stellung = schlage(jetzt, dt, { luft: lage.luft, tempo: tempo.gesamt });
    const sitz = schwebe(lage, { stellung, tempo, jetzt });
    const massstab = sitz.gezeigt / breite;
    setze(sitz, massstab);
    nachSetzen(sitz);
    nummer += 1;
    if (!istImFenster(sitz) || (stellung.ruht && nummer % MASS.ruheBilder > 0)) return;
    const { deckkraft, ...schatten } = schattenBei(sitz, massstab);
    zeichne(stellung, { ...schatten, deckkraft: deckkraft.toFixed(ZIFFERN) });
  };

  flaeche.className = "flug";
  flaeche.setAttribute("aria-hidden", "true");
  flaeche.style.transformOrigin = `${fuss[0]}px ${fuss[1]}px`;
  zeige(zuletzt);
  einsetzen(flaeche);
  classList.add(`${klasse}-an`);
  const beobachter = new IntersectionObserver(() => {
    naechstes ??= requestAnimationFrame(zeige);
  });
  for (const abschnitt of nurBei) beobachter.observe(abschnitt);

  return () => {
    beobachter.disconnect();
    cancelAnimationFrame(naechstes);
    abbruch.abort();
    flaeche.remove();
    classList.remove(`${klasse}-an`, `${klasse}-los`);
  };
}

export function lassFliegen(fassung, { fliegt, starte }) {
  const medium = matchMedia(fliegt);
  const bild = new Image();
  let beende = null;
  const stelleUm = () => {
    beende?.();
    beende = null;
    if (!medium.matches) return;
    bild.src ||= fassung.querySelector(".sw-fluegel").src;
    if (bild.naturalWidth > 0) beende = starte(bild);
  };
  bild.addEventListener("load", stelleUm);
  medium.addEventListener("change", stelleUm);
  stelleUm();
}
