import { haltepunkte } from "../geschichte/desktop.js";
import { glatt, klemme } from "../geschichte/rechnen.js";

const GLEITET = "(not (pointer: coarse)) and (prefers-reduced-motion: no-preference)";
const TASTENRICHTUNG = { "ArrowDown": 1, "PageDown": 1, " ": 1, "ArrowUp": -1, "PageUp": -1 };
const RUHE_MS = 140;
const EINGABE_WIRKT_MS = 1000;
const KLEINE_BEWEGUNG_PX = 24;
const EIN_HALT_GENUEGT = 0.06;
const HALB = 2;
const RUNDUNG_PX = 2;
const DAUER_MS = { fest: 350, jeFenster: 650, hoechstens: 1400 };

const seitenende = () => document.documentElement.scrollHeight - innerHeight;

function abschnittsZonen(fassung) {
  const abschnitte = [...fassung.querySelectorAll(":scope > section:not([data-geschichte])")];
  return abschnitte.map((abschnitt) => {
    const { top, bottom } = abschnitt.getBoundingClientRect();
    const von = Math.min(seitenende(), top + scrollY);
    const letzter = abschnitt === abschnitte.at(-1);
    const bis = Math.max(von, letzter ? seitenende() : bottom + scrollY - innerHeight);
    if (bis - von > EIN_HALT_GENUEGT * innerHeight) return [von, bis];
    const mittig = letzter ? bis : (von + bis) / HALB;
    return [mittig, mittig];
  });
}

const naechster = (halte, stelle) => halte.reduce((bester, halt) => (Math.abs(halt - stelle) < Math.abs(bester - stelle) ? halt : bester));

function sucheZiel(fassung, { anfang, stelle, richtung }) {
  const zonen = abschnittsZonen(fassung);
  if (zonen.some(([von, bis]) => stelle > von && stelle < bis)) return stelle;
  const halte = [...haltepunkte(), ...zonen.flat()];
  if ((stelle - anfang) * richtung < KLEINE_BEWEGUNG_PX) return naechster(halte, stelle);
  const voraus = halte.filter((halt) => (halt - anfang) * richtung > EIN_HALT_GENUEGT * innerHeight);
  return voraus.length > 0 ? naechster(voraus, stelle) : stelle;
}

class Anhalten {
  constructor(fassung) {
    this.fassung = fassung;
    this.medium = matchMedia(GLEITET);
    this.anfang = scrollY;
    this.richtung = 0;
    this.eingegeben = -Infinity;
    this.fahrt = null;
    this.warten = 0;
  }

  gleite(ziel) {
    const von = scrollY;
    const dauer = Math.min(DAUER_MS.hoechstens, DAUER_MS.fest + (DAUER_MS.jeFenster * Math.abs(ziel - von)) / innerHeight);
    const fahrt = { ziel, richtung: Math.sign(ziel - von), bild: 0 };
    this.fahrt = fahrt;
    let start = null;
    let gesetzt = von;
    const zeichne = (jetzt) => {
      if (Math.abs(scrollY - gesetzt) > RUNDUNG_PX) {
        this.fahrt = null;
        this.warteAufRuhe();
        return;
      }
      start ??= jetzt;
      const anteil = klemme((jetzt - start) / dauer);
      gesetzt = von + (ziel - von) * glatt(anteil);
      scrollTo({ top: gesetzt, behavior: "instant" });
      if (anteil < 1) fahrt.bild = requestAnimationFrame(zeichne);
      else this.kommeAn();
    };
    fahrt.bild = requestAnimationFrame(zeichne);
  }

  kommeAn() {
    this.fahrt = null;
    this.anfang = scrollY;
    this.eingegeben = -Infinity;
  }

  unterbrich(richtung) {
    if (!this.fahrt) return;
    cancelAnimationFrame(this.fahrt.bild);
    if (richtung !== this.fahrt.richtung) this.anfang = this.fahrt.ziel;
    this.fahrt = null;
  }

  ruht() {
    if (this.fahrt) return;
    const stelle = scrollY;
    const vomNutzer = this.richtung !== 0 && performance.now() - this.eingegeben < EINGABE_WIRKT_MS;
    const ziel = vomNutzer && stelle !== this.anfang ? sucheZiel(this.fassung, { anfang: this.anfang, stelle, richtung: this.richtung }) : stelle;
    if (Math.abs(ziel - stelle) >= 1) this.gleite(ziel);
    else this.anfang = stelle;
  }

  warteAufRuhe() {
    clearTimeout(this.warten);
    this.warten = setTimeout(() => this.ruht(), RUHE_MS);
  }

  eingabe(richtung) {
    if (!richtung || !this.medium.matches || this.fassung.offsetHeight === 0) return;
    this.unterbrich(richtung);
    this.richtung = richtung;
    this.eingegeben = performance.now();
    this.warteAufRuhe();
  }

  starte() {
    addEventListener("wheel", ({ deltaY, ctrlKey }) => this.eingabe(ctrlKey ? 0 : Math.sign(deltaY)), { passive: true });
    addEventListener("keydown", ({ key, shiftKey }) => this.eingabe((TASTENRICHTUNG[key] ?? 0) * (key === " " && shiftKey ? -1 : 1)));
    document.addEventListener("scroll", () => this.fahrt || this.warteAufRuhe(), { passive: true });
  }
}

export const lassAnhalten = (fassung) => new Anhalten(fassung).starte();
