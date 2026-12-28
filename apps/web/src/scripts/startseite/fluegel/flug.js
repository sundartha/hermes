import daten from "../../../lib/startseite/fluegel.json";
import { neuerNachlauf } from "./nachlauf.js";
import { neuerSchlag } from "./schlag.js";
import { naehere } from "./start.js";
import { neueZeichnung } from "./zeichnen.js";

const MASS = daten.flug;
const SEKUNDE_MS = 1000;
const HALBKREIS_GRAD = 180;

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

function schattenBei({ breite, dreh, luft }, massstab) {
  const { schatten } = MASS;
  const mass = Math.max(schatten.min, Math.min(schatten.max, breite / schatten.breite));
  const [quer, tief, deckkraft] = [schatten.quer, schatten.tief, schatten.deckkraft].map(([sitzend, dazu]) => sitzend + dazu * luft);
  const winkel = (-dreh * Math.PI) / HALBKREIS_GRAD;
  const [cos, sin] = [Math.cos(winkel), Math.sin(winkel)].map((wert) => (wert * mass) / massstab);
  return { quer: quer * cos - tief * sin, tief: quer * sin + tief * cos, unschaerfe: (schatten.unschaerfe * luft) / massstab, deckkraft };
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
    gezeigt: breite * (1 + MASS.groesser * luft),
  };
}

export function starteFlug(bild, { neueBahn, nachSetzen }) {
  const { classList } = document.documentElement;
  const abbruch = new AbortController();
  const zeichnung = neueZeichnung(bild);
  if (!zeichnung) return () => {};
  const { breite, flaeche, fuss, zeichne } = zeichnung;
  const hoeheJeBreite = bild.naturalHeight / bild.naturalWidth;
  const bahn = neueBahn({
    logo: document.querySelector(".kopf .marke img"),
    hoeheJeBreite,
    beimAbheben: () => classList.add("flug-los"),
    signal: abbruch.signal,
  });
  const fliegeHinterher = neuerNachlauf(MASS.nachlauf);
  const schlage = neuerSchlag();
  const miss = neuesTempo();
  let zuletzt = performance.now();
  let naechstes = null;
  const nachAllenAnderen = new MessageChannel();

  const setze = ({ links, oben, dreh }, massstab) => {
    flaeche.style.transform = `translate(${links - fuss[0]}px, ${oben - fuss[1]}px) rotate(${dreh}deg) scale(${massstab})`;
  };
  const istImFenster = ({ oben, gezeigt }) => oben > -gezeigt && oben - (1 + hoeheJeBreite) * gezeigt < innerHeight;

  const zeige = (jetzt) => {
    naechstes = requestAnimationFrame(zeige);
    nachAllenAnderen.port2.postMessage(null);
    const dt = Math.max(0, Math.min(MASS.maxDt, (jetzt - zuletzt) / SEKUNDE_MS));
    zuletzt = jetzt;
    const lage = fliegeHinterher(bahn(jetzt, dt), dt);
    const tempo = miss(lage, dt);
    const stellung = schlage(jetzt, dt, { luft: lage.luft, tempo: tempo.gesamt });
    const sitz = schwebe(lage, { stellung, tempo, jetzt });
    const massstab = sitz.gezeigt / breite;
    setze(sitz, massstab);
    nachSetzen(sitz);
    if (istImFenster(sitz)) zeichne(stellung, schattenBei(sitz, massstab), massstab);
  };

  nachAllenAnderen.port1.onmessage = () => {
    cancelAnimationFrame(naechstes);
    naechstes = requestAnimationFrame(zeige);
  };
  flaeche.className = "flug";
  flaeche.setAttribute("aria-hidden", "true");
  flaeche.style.transformOrigin = `${fuss[0]}px ${fuss[1]}px`;
  zeige(zuletzt);
  document.body.append(flaeche);
  classList.add("flug-an");

  return () => {
    nachAllenAnderen.port1.close();
    cancelAnimationFrame(naechstes);
    abbruch.abort();
    flaeche.remove();
    classList.remove("flug-an", "flug-los");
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
    bild.src ||= fassung.querySelector(".schutz-fluegel").src;
    if (bild.naturalWidth > 0) beende = starte(bild);
  };
  bild.addEventListener("load", stelleUm);
  medium.addEventListener("change", stelleUm);
  stelleUm();
}
