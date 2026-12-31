import { behalteRichtung, buehne, folge, haltepunkte, setzeRichtung } from "../geschichte/desktop.js";
import { lageImDokument } from "../geschichte/masse.js";
import { dauerFuerWeg, neueFahrt, neuesZugtempo } from "./fahrt.js";
import { lassMitFingerWischen } from "./finger.js";
import { neueGeste } from "./geste.js";
import { neueSeitenstelle } from "./seitenstelle.js";
import { rolltSelbst } from "./rollt-selbst.js";
import { freierRand, halbVerlassenerHalt, haltMitElement, naechsterHalt, rolleBis, zoneAus } from "./zonen.js";

const RUHIG = "(prefers-reduced-motion: reduce)";
const TASTENRICHTUNG = { "ArrowDown": 1, "PageDown": 1, " ": 1, "ArrowUp": -1, "PageUp": -1 };
const TASTENWEG = { pfeil: 0.12, seite: 0.85 };
const ZEILE_PX = 33;
const NIMMT_TASTEN_SELBST = 'input, textarea, select, [contenteditable], [role="tablist"], [role="radiogroup"], [role="listbox"], [role="menu"]';
const DRUECKT_MIT_LEERTASTE = 'button, summary, [role="button"]';
const RUNDUNG_PX = 2;
const FAHRT_MS = 2400;
const ROLLEN_MS = { rad: 180, taste: 600 };
const RUHE_MS = 250;
const ERSTES_BILD_MS = 16;

const seite = document.documentElement;
const seitenende = () => seite.scrollHeight - innerHeight;
const offenerDialog = () => document.querySelector("dialog[open]") !== null;
const rastetDerBrowserEin = () => seite.hasAttribute("data-rastet-ein") && !seite.hasAttribute("data-gefuehrt");

function fensterOhneLeiste(abschnitt) {
  const { minHeight, scrollMarginTop, scrollMarginBottom } = getComputedStyle(abschnitt);
  return parseFloat(minHeight) + parseFloat(scrollMarginTop) + parseFloat(scrollMarginBottom) || 0;
}

function scrolltDieSeite(ereignis) {
  const { deltaX, deltaY, ctrlKey, target } = ereignis;
  return !ctrlKey && deltaY !== 0 && Math.abs(deltaX) <= Math.abs(deltaY) && !rolltSelbst(target);
}

function richtungDerTaste({ key, shiftKey, ctrlKey, metaKey, altKey, defaultPrevented }) {
  if (ctrlKey || metaKey || altKey || defaultPrevented || offenerDialog()) return 0;
  return (TASTENRICHTUNG[key] ?? 0) * (key === " " && shiftKey ? -1 : 1);
}

function deltaInPixeln({ deltaY, deltaMode }) {
  return deltaY * [1, ZEILE_PX, innerHeight][deltaMode];
}

function istZuSehen(element) {
  const { top, bottom } = element.getBoundingClientRect();
  return element !== document.body && !element.matches(".fa-halt") && bottom > 0 && top < innerHeight;
}

function naechsterFokus({ rastpunkte, knoepfe, szene, knopf, richtung }) {
  const vonDenSzenenZuDenKnoepfen = knopf < 0 && richtung < 0 && szene === 1;
  const daneben = vonDenSzenenZuDenKnoepfen ? knoepfe.at(-1) : knopf >= 0 && knoepfe[knopf + richtung];
  return daneben || rastpunkte[szene + richtung];
}

class Anhalten {
  constructor(fassung) {
    this.abschnitte = [...fassung.querySelectorAll(":scope > section:not([data-geschichte])")];
    this.geschichte = fassung.querySelector(":scope > [data-geschichte]");
    this.ruhig = matchMedia(RUHIG);
    this.geste = neueGeste();
    this.fahrt = null;
    this.gezogen = false;
    this.ort = neueSeitenstelle(buehne);
    folge(this.ort);
    this.zug = neuesZugtempo();
    this.steht = null;
    this.mitTasten = true;
    this.rastpunkte = [...this.geschichte.querySelectorAll(".fa-halt")];
    this.vorTab = null;
    this.startpunkt = null;
    this.warten = 0;
  }

  setzeFahrt(fahrt) {
    this.fahrt = fahrt;
    seite.toggleAttribute("data-faehrt", fahrt !== null || this.gezogen);
  }

  zonen() {
    const letzter = this.abschnitte.at(-1);
    const spiel = Math.max(...this.abschnitte.slice(0, -1).map(fensterOhneLeiste)) - innerHeight;
    return this.abschnitte.map((abschnitt) => {
      const { oben, unten } = lageImDokument(abschnitt);
      const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(abschnitt);
      const von = Math.min(seitenende(), oben - parseFloat(scrollMarginTop));
      const ende = unten - innerHeight + parseFloat(scrollMarginBottom);
      return zoneAus({ von, bis: Math.max(von, abschnitt === letzter ? seitenende() : ende), letzter: abschnitt === letzter, hoehe: innerHeight, spiel });
    });
  }

  halte() {
    return [...haltepunkte(), ...this.zonen().flat()];
  }

  stelle() {
    return this.fahrt?.ziel ?? this.ort.jetzt();
  }

  fuehre() {
    cancelAnimationFrame(this.fahrt?.bild);
    this.setzeFahrt(null);
    this.steht = null;
    seite.setAttribute("data-gefuehrt", "");
  }

  tempo() {
    return this.fahrt?.lauf.tempo() ?? this.zug.tempo(performance.now());
  }

  gleite(ziel, { dauer, tempo = this.tempo(), vorDemSetzen = () => {} } = {}) {
    this.fuehre();
    this.zug.vergiss();
    const von = this.ort.jetzt();
    const lauf = neueFahrt({ von, ziel, tempo, dauer: this.ruhig.matches ? 0 : (dauer ?? dauerFuerWeg({ ganz: FAHRT_MS, weg: Math.abs(ziel - von), hoehe: innerHeight })) });
    const fahrt = { ziel, lauf, bild: 0 };
    this.setzeFahrt(fahrt);
    let vorher = null;
    const zeichne = (jetzt) => {
      if (this.ort.wurdeVerlassen()) {
        this.setzeFahrt(null);
        this.ort.gibFrei();
        return;
      }
      const stelle = lauf.weiter(vorher === null ? ERSTES_BILD_MS : jetzt - vorher);
      vorher = jetzt;
      const aufDerSeite = Math.max(0, Math.min(seitenende(), stelle));
      vorDemSetzen(aufDerSeite);
      this.ort.setze(aufDerSeite);
      if (stelle === ziel) this.kommeAn();
      else fahrt.bild = requestAnimationFrame(zeichne);
    };
    fahrt.bild = requestAnimationFrame(zeichne);
  }

  kommeAn() {
    this.setzeFahrt(null);
    this.ort.kommeAn();
    const halte = this.halte();
    const amEnde = seitenende() - scrollY <= RUNDUNG_PX;
    const nummer = amEnde ? halte.length - 1 : halte.findIndex((halt) => Math.abs(halt - scrollY) <= RUNDUNG_PX);
    this.steht = nummer < 0 ? null : { nummer, stelle: scrollY, hoehe: seite.scrollHeight };
  }

  schalteWeiter(richtung) {
    const ziel = naechsterHalt(this.halte(), { stelle: this.stelle(), richtung, hoehe: innerHeight });
    if (Math.abs(ziel - this.ort.jetzt()) > RUNDUNG_PX) this.gleite(ziel);
  }

  freierRand(richtung) {
    return freierRand(this.zonen(), { stelle: this.stelle(), richtung });
  }

  rolleImAbschnitt(rand, delta) {
    const hier = this.stelle();
    const ziel = rolleBis({ stelle: hier, delta, rand, hoehe: innerHeight });
    if (ziel === rand) this.geste.verbrauche();
    if (this.geste.gerastet() || Math.abs(ziel - hier) > Math.abs(delta)) return this.gleite(ziel, { dauer: ROLLEN_MS.rad });
    this.zieheZu(ziel);
  }

  zieheZu(stelle) {
    this.fuehre();
    this.zug.merke(stelle, performance.now());
    behalteRichtung(stelle);
    this.ort.setze(stelle);
  }

  nimmInDieHand() {
    this.gezogen = true;
  }

  lasseLos({ hier, ziel }) {
    this.gezogen = false;
    if (ziel !== hier) setzeRichtung(ziel < hier);
    this.gleite(ziel, { vorDemSetzen: behalteRichtung });
  }

  uebernimm(richtung) {
    const hier = this.stelle();
    const rand = this.freierRand(richtung);
    if (richtung < 0 && hier <= 0) return this.ueberlasseDemBrowser();
    if (rand !== null) {
      if (Math.abs(rand - hier) > innerHeight) return this.ueberlasseDemBrowser();
      return { hier, ab: this.ort.jetzt(), zurueck: this.freierRand(-1) ?? hier, vor: this.freierRand(1) ?? hier, frei: true };
    }
    const nachbar = (wohin) => (this.freierRand(wohin) === null ? naechsterHalt(this.halte(), { stelle: hier, richtung: wohin, hoehe: innerHeight }) : hier);
    return { hier, ab: this.ort.jetzt(), zurueck: nachbar(-1), vor: nachbar(1), frei: false };
  }

  ueberlasseDemBrowser() {
    seite.removeAttribute("data-gefuehrt");
    return null;
  }

  gibAb() {
    if (!this.fahrt) this.ueberlasseDemBrowser();
  }

  drehe(ereignis) {
    if (this.ruhig.matches || !scrolltDieSeite(ereignis)) return;
    ereignis.preventDefault();
    const { geste } = this;
    const delta = deltaInPixeln(ereignis);
    geste.lies({ delta, raste: ereignis.wheelDeltaY, zeit: ereignis.timeStamp, faehrt: this.fahrt !== null });
    if (geste.verbraucht() || Math.sign(delta) !== geste.richtung()) return;
    const rand = this.freierRand(geste.richtung());
    if (rand !== null) this.rolleImAbschnitt(rand, delta);
    else if (geste.reicht()) {
      geste.verbrauche();
      this.schalteWeiter(geste.richtung());
    }
  }

  gehoertDemElement(taste, element) {
    if (element.closest(NIMMT_TASTEN_SELBST)) return true;
    return taste === " " && this.mitTasten && element.closest(DRUECKT_MIT_LEERTASTE) !== null;
  }

  druecke(ereignis) {
    const { key, target, repeat } = ereignis;
    if (key === "Tab") return this.tabbe(ereignis);
    const richtung = richtungDerTaste(ereignis);
    if (!richtung || this.gehoertDemElement(key, target)) return;
    ereignis.preventDefault();
    if (target.matches(DRUECKT_MIT_LEERTASTE)) target.blur();
    const rand = this.freierRand(richtung);
    if (rand !== null) this.blaettere(rand, richtung * (key.startsWith("Arrow") ? TASTENWEG.pfeil : TASTENWEG.seite));
    else if (!repeat) this.schalteWeiter(richtung);
  }

  tabbe(ereignis) {
    const richtung = ereignis.shiftKey ? -1 : 1;
    const mitTasten = this.mitTasten;
    this.mitTasten = true;
    this.vorTab = { von: this.ort.jetzt(), tempo: this.tempo() };
    if (offenerDialog()) return;
    const szene = haltepunkte().findIndex((halt) => Math.abs(halt - this.stelle()) <= RUNDUNG_PX);
    if (szene < 0) return this.tabbeImAbschnitt();
    const knoepfe = [...this.geschichte.querySelectorAll("button")].filter((knopf) => knopf.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const knopf = mitTasten ? knoepfe.indexOf(document.activeElement) : -1;
    const naechster = naechsterFokus({ rastpunkte: this.rastpunkte, knoepfe, szene, knopf, richtung });
    if (naechster) ereignis.preventDefault();
    else if (knopf >= 0) return;
    (naechster ?? this.rastpunkte[szene]).focus({ preventScroll: true });
  }

  tabbeImAbschnitt() {
    const nummer = this.zonen().findIndex(([von, bis]) => this.stelle() >= von - RUNDUNG_PX && this.stelle() <= bis + RUNDUNG_PX);
    if (nummer < 0 || istZuSehen(document.activeElement)) return;
    this.startpunkt = nummer === 0 ? document.body : this.abschnitte[nummer];
    this.startpunkt.setAttribute("tabindex", "-1");
    this.startpunkt.focus({ preventScroll: true });
  }

  zeigeFokus(element) {
    if (this.vorTab === null || element === this.startpunkt) return;
    const { von, tempo } = this.vorTab;
    this.vorTab = null;
    requestAnimationFrame(() => {
      const ziel = this.haltFuer(element, von);
      if (ziel === null || Math.abs(ziel - von) <= RUNDUNG_PX) return;
      if (!this.fahrt) this.zieheZu(von);
      this.gleite(ziel, { tempo });
    });
  }

  haltFuer(element, von) {
    const szene = this.rastpunkte.indexOf(element);
    if (szene >= 0) return haltepunkte()[szene];
    const nummer = this.abschnitte.findIndex((abschnitt) => abschnitt.contains(element));
    if (nummer < 0) return null;
    return haltMitElement(this.zonen()[nummer], { von, ...lageImDokument(element), hoehe: innerHeight });
  }

  blaettere(rand, fenster) {
    this.gleite(rolleBis({ stelle: this.stelle(), delta: fenster * innerHeight, rand, hoehe: innerHeight }), { dauer: ROLLEN_MS.taste });
  }

  bleibeAmHalt() {
    const { steht } = this;
    if (!steht || this.fahrt || this.gezogen || rastetDerBrowserEin()) return;
    const halt = this.halte()[steht.nummer];
    behalteRichtung(halt);
    this.ort.setze(halt);
    this.kommeAn();
  }

  gescrollt() {
    const { steht } = this;
    if (steht && seite.scrollHeight === steht.hoehe && Math.abs(scrollY - steht.stelle) > RUNDUNG_PX) this.steht = null;
    clearTimeout(this.warten);
    if (!this.fahrt && !this.steht) this.warten = setTimeout(() => this.ruht(), RUHE_MS);
  }

  ruht() {
    if (this.fahrt || this.gezogen || rastetDerBrowserEin()) return;
    const ziel = this.ruhig.matches ? null : halbVerlassenerHalt(haltepunkte(), scrollY);
    if (ziel === null) this.kommeAn();
    else this.gleite(ziel, { vorDemSetzen: behalteRichtung });
  }

  setzeRastpunkte() {
    const { oben } = lageImDokument(this.geschichte);
    const stellen = haltepunkte();
    this.rastpunkte.forEach((punkt, nummer) => punkt.style.setProperty("top", `${stellen[nummer] - oben}px`));
    this.geschichte.setAttribute("data-halte", "");
  }

  starte() {
    addEventListener("wheel", (ereignis) => this.drehe(ereignis), { passive: false });
    lassMitFingerWischen(this);
    addEventListener("keydown", (ereignis) => this.druecke(ereignis));
    addEventListener("focusin", ({ target }) => this.zeigeFokus(target));
    addEventListener("pointerdown", () => (this.mitTasten = false), { capture: true, passive: true });
    document.addEventListener("scroll", () => this.gescrollt(), { passive: true });
    const neuMessen = () => {
      this.setzeRastpunkte();
      this.bleibeAmHalt();
    };
    addEventListener("resize", neuMessen);
    document.fonts?.ready.then(neuMessen);
    this.setzeRastpunkte();
  }
}

export function lassAnhalten(fassung) {
  const anhalten = new Anhalten(fassung);
  anhalten.starte();
  return { gleiteZurSzene: (nummer) => anhalten.gleite(haltepunkte()[nummer]) };
}
