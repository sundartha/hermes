import { LANG_EVENT, t } from "../../lib/i18n.js";
import daten from "../../lib/geschichte/ablauf.json";

const RUHIG_MEDIUM = "(prefers-reduced-motion: reduce)";
const SEKUNDE_MS = 1000;
const RICHTUNG_PX = 4;
const GLEICH = 0.0001;
const SICHTBAR_AB = 0.002;
const RUHIG_SPIELRAUM = 0.004;
const MINUTEN_JE_STUNDE = 60;
const FUENFERSCHRITTE_JE_STUNDE = 12;
const FUENF = 5;
const ZIFFERN = 2;
const AUS_PX = 4;
const DREI = 3;
const ZWEI = 2;
const LAGE_STELLEN = 3;
const AUS_STUFE = 4;

const klemme = (wert) => Math.min(1, Math.max(0, wert));
const strecke = (wert, von, bis) => klemme((wert - von) / (bis - von));
const glatt = (wert) => wert * wert * (DREI - ZWEI * wert);
const klappe = (element, an) => element.classList.toggle("da", an);

function wegTabelle(stuecke) {
  const summe = stuecke.reduce((rest, [, gewicht]) => rest + gewicht, 0);
  let lauf = 0;
  return [[0, 0], ...stuecke.map(([stand, gewicht]) => {
    lauf += gewicht;
    return [stand, lauf / summe];
  })];
}

function standBei(weg, anteil) {
  let nummer = 1;
  while (nummer < weg.length - 1 && weg[nummer][1] < anteil) nummer += 1;
  const [von, bis] = [weg[nummer - 1], weg[nummer]];
  return von[0] + (bis[0] - von[0]) * strecke(anteil, von[1], bis[1]);
}

function rastein(liste, roh) {
  let nummer = liste.length - 1;
  while (nummer > 0 && liste[nummer] > roh + RUHIG_SPIELRAUM) nummer -= 1;
  return liste[nummer];
}

function spur(liste, stand) {
  let nummer = 1;
  while (nummer < liste.length - 1 && liste[nummer][0] < stand) nummer += 1;
  const [von, bis] = [liste[nummer - 1], liste[nummer]];
  return von[1] + (bis[1] - von[1]) * glatt(strecke(stand, von[0], bis[0]));
}

function farbe(liste, stand) {
  let nummer = 1;
  while (nummer < liste.length - 1 && liste[nummer][0] < stand) nummer += 1;
  const [von, bis] = [liste[nummer - 1], liste[nummer]];
  const anteil = strecke(stand, von[0], bis[0]);
  return `rgb(${von[1].map((wert, kanal) => Math.round(wert + (bis[1][kanal] - wert) * anteil)).join(",")})`;
}

function setzeText(element, schluessel) {
  const sprache = document.documentElement.lang;
  if (element.dataset.i18n === schluessel && element.dataset.sprache === sprache) return;
  element.setAttribute("data-i18n", schluessel);
  element.setAttribute("data-sprache", sprache);
  const wert = t(schluessel);
  element.replaceChildren(typeof wert === "string" ? wert : wert.map((teil) => (typeof teil === "string" ? teil : teil.text ?? "")).join(""));
}

function blende(element, wert) {
  element.style.setProperty("opacity", wert.toFixed(ZIFFERN + 1));
}

function setzeDeckkraft(element, wert) {
  blende(element, wert);
  element.style.setProperty("visibility", wert > SICHTBAR_AB ? "visible" : "hidden");
}

function zeigeBlase(blase, stand) {
  const rampe = daten.rampe;
  const deckkraft = strecke(stand, blase.da - rampe, blase.da) * (1 - strecke(stand, blase.weg, blase.weg + rampe));
  blase.element.toggleAttribute("hidden", deckkraft <= SICHTBAR_AB);
  blende(blase.element, deckkraft);
  const fassung = blase.ab.findLastIndex((ab) => stand >= ab);
  blase.texte.forEach((text, nummer) => text.toggleAttribute("hidden", nummer !== fassung));
}

function zeigeUhr(teile, stand) {
  const minuten = Math.round(spur(daten.uhr, stand) * FUENFERSCHRITTE_JE_STUNDE) * FUENF;
  const ziffern = (zahl) => String(zahl).padStart(ZIFFERN, "0");
  teile.uhrzeit.replaceChildren(`${ziffern(Math.floor(minuten / MINUTEN_JE_STUNDE))}:${ziffern(minuten % MINUTEN_JE_STUNDE)}`);
  setzeDeckkraft(teile.uhr, strecke(stand, ...daten.uhrEin) * (1 - strecke(stand, ...daten.uhrAus)));
}

function zeigeOrt(teile, stand) {
  const satz = daten.saetze.find(([von, bis]) => stand >= von && stand < bis);
  const ort = daten.orte.findLast(([ab]) => stand >= ab);
  setzeText(teile.ort, ort[1]);
  if (satz) setzeText(teile.satz, satz[2]);
  setzeDeckkraft(teile.satz, satz ? 1 : 0);
}

function verschiebe(element, em) {
  element.style.setProperty("transform", `translateX(${(-em).toFixed(LAGE_STELLEN)}em)`);
}

const ausklang = (wert) => 1 - (1 - wert) ** AUS_STUFE;
const setzeSichtbar = (element, an) => element.style.setProperty("visibility", an ? "inherit" : "hidden");

function zeigeHimmel(teile, stand) {
  blende(teile["himmel-tag"], strecke(stand, ...daten.tag) * (1 - strecke(stand, ...daten.tagAus)));
  blende(teile["himmel-abend"], strecke(stand, ...daten.abend));
  blende(teile["himmel-nacht"], strecke(stand, ...daten.nacht));
  blende(teile.sterne, strecke(stand, ...daten.sterne));
  const { sonne, mond } = daten;
  const lauf = strecke(stand, ...sonne.lauf);
  const bahn = Math.sin(Math.PI * (sonne.start + sonne.bogen * lauf));
  teile.sonne.style.setProperty("transform", `translate(${(sonne.x[0] + sonne.x[1] * lauf).toFixed(ZIFFERN)}em,${(sonne.y[0] - bahn * sonne.y[1]).toFixed(ZIFFERN)}em)`);
  const auf = ausklang(strecke(stand, ...mond.auf));
  teile.mond.style.setProperty("transform", `translate(${mond.x}em,${(mond.y[0] - mond.y[1] * auf).toFixed(ZIFFERN)}em) rotate(${mond.dreh}deg)`);
  setzeSichtbar(teile.sonne, stand < sonne.bis);
  setzeSichtbar(teile.mond, stand > mond.ab);
}

function zeigeWelt(teile, orte, stand) {
  const lage = spur(daten.kamera, stand);
  verschiebe(teile.welt, lage);
  daten.tiefe.forEach((ebene) => {
    const element = teile[ebene.teil];
    verschiebe(element, lage * ebene.faktor);
    element.style.setProperty("color", farbe(ebene.farben, stand));
  });
  orte.forEach((ort) => ort.style.setProperty("visibility", Math.abs(lage - Number(ort.dataset.x)) < daten.sichtweite ? "inherit" : "hidden"));
  zeigeHimmel(teile, stand);
}

function setzeKlassen(fest, anteil) {
  const kopf = document.documentElement;
  kopf.classList.toggle("fahrt-an", fest);
  kopf.classList.toggle("fahrt-durch", anteil >= 0);
  kopf.classList.toggle("fahrt-zu", anteil >= 1);
}

function blasenDerSection(section) {
  return [...section.querySelectorAll('[data-teil="blase"]')].map((element) => {
    const eintrag = daten.blasen.find((blase) => blase.id === element.dataset.blase);
    return { ...eintrag, element, texte: [...element.querySelectorAll("p")] };
  });
}

function teileDerSection(section) {
  return Object.fromEntries([...section.querySelectorAll("[data-teil]")].map((element) => [element.dataset.teil, element]));
}

class Geschichte {
  constructor(section) {
    this.section = section;
    this.teile = teileDerSection(section);
    this.buehne = this.teile.buehne;
    this.blasen = blasenDerSection(section);
    this.orte = [...section.querySelectorAll("[data-x]")];
    this.weg = wegTabelle(daten.stuecke);
    this.medium = matchMedia(RUHIG_MEDIUM);
    this.ruhig = this.medium.matches;
    this.stand = -1;
    this.ziel = 0;
    this.zuletzt = 0;
    this.letzterStand = scrollY;
    this.rauf = false;
    this.fest = false;
    this.laeuft = false;
  }

  zeige(stand) {
    this.stand = stand;
    this.blasen.forEach((blase) => zeigeBlase(blase, stand));
    zeigeUhr(this.teile, stand);
    zeigeOrt(this.teile, stand);
    zeigeWelt(this.teile, this.orte, stand);
    setzeDeckkraft(this.teile.titel, 1 - strecke(stand, ...daten.titel));
    setzeDeckkraft(this.teile.schluss, strecke(stand, ...daten.schluss));
    klappe(this.teile.skip, this.fest && stand > daten.skip[0] && stand < daten.skip[1]);
  }

  schritt(jetzt) {
    this.laeuft = false;
    const dt = Math.max(0, Math.min(daten.maxDt, (jetzt - this.zuletzt) / SEKUNDE_MS));
    this.zuletzt = jetzt;
    const neu = this.stand < 0 ? this.ziel : this.stand + (this.ziel - this.stand) * (1 - Math.exp(-dt * daten.gleiten));
    const stand = Math.abs(neu - this.ziel) < GLEICH ? this.ziel : neu;
    this.zeige(stand);
    if (stand !== this.ziel) this.anfordern();
  }

  anfordern() {
    if (this.laeuft) return;
    this.laeuft = true;
    this.zuletzt = performance.now();
    requestAnimationFrame((jetzt) => this.schritt(jetzt));
  }

  merkeRichtung() {
    if (Math.abs(scrollY - this.letzterStand) <= RICHTUNG_PX) return;
    this.rauf = scrollY < this.letzterStand;
    this.letzterStand = scrollY;
  }

  lies() {
    const box = this.section.getBoundingClientRect();
    if (box.height === 0) return;
    const anteil = -box.top / Math.max(1, box.height - this.buehne.offsetHeight);
    this.fest = anteil >= 0 && anteil < 1;
    const roh = standBei(this.weg, klemme(anteil));
    this.ziel = this.ruhig ? rastein(daten.ruhig, roh) : roh;
    this.merkeRichtung();
    setzeKlassen(this.fest, anteil);
    const drueber = Math.max(0, -this.buehne.getBoundingClientRect().top);
    blende(this.teile.vorn, 1 - strecke(drueber, 0, AUS_PX));
    if (this.ruhig || this.stand < 0) this.zeige(this.ziel);
    else this.anfordern();
  }

  ueberspringen() {
    const box = this.section.getBoundingClientRect();
    const ziel = this.rauf ? box.top + scrollY - innerHeight : box.bottom + scrollY;
    scrollTo({ top: Math.max(0, ziel), behavior: "instant" });
  }

  starte() {
    const neuLesen = () => this.lies();
    document.addEventListener("scroll", neuLesen, { passive: true });
    addEventListener("resize", neuLesen);
    document.addEventListener(LANG_EVENT, () => this.zeige(this.stand));
    this.medium.addEventListener("change", () => {
      this.ruhig = this.medium.matches;
      this.lies();
    });
    this.teile.skip.addEventListener("click", () => this.ueberspringen());
    this.lies();
  }
}

export function starte(fassung) {
  const section = document.querySelector(`[data-fassung="${fassung}"] section`);
  if (!section) return null;
  const geschichte = new Geschichte(section);
  geschichte.starte();
  return geschichte;
}
