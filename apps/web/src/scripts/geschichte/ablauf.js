import { LANG_EVENT, t } from "../../lib/i18n.js";
import daten from "../../lib/geschichte/ablauf.json";
import handy from "../../lib/geschichte/handy.json";
import desktop from "../../lib/geschichte/desktop.json";
import { glatt, imRahmen, klemme, spur, strecke } from "./rechnen.js";
import { neuerBote } from "./bote.js";
import { neueKamera } from "./kamera.js";
import { neuerHimmel } from "./himmel.js";

const LAGEN = { handy, desktop };
const HOCHKANT_WIE_IN_DESKTOP_CSS = "(max-aspect-ratio: 1/1)";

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
const LAGE_STELLEN = 3;
const ZOOM_STELLEN = 4;
const AUS_STUFE = 4;
const FUEHRUNG_AUS_ANFANG = 0.45;
const FUEHRUNG_AUS_LAENGE = 0.55;
const FRACHT_MIN = 0.01;
const IM_BILD = 0.999;
const FUEHRUNG = { fuss: 10, ein: 0.5, aus: [FUEHRUNG_AUS_ANFANG, FUEHRUNG_AUS_LAENGE] };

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
  const satzImSchild = Boolean(satz) && !teile.satz;
  setzeText(teile.ort, satzImSchild ? satz[2] : ort[1]);
  teile.ort.classList.toggle("satz", satzImSchild);
  if (!teile.satz) return;
  if (satz) setzeText(teile.satz, satz[2]);
  setzeDeckkraft(teile.satz, satz ? 1 : 0);
}

const ausklang = (wert) => 1 - (1 - wert) ** AUS_STUFE;
const setzeSichtbar = (element, an) => element.style.setProperty("visibility", an ? "inherit" : "hidden");

function zeigeHimmel(teile, himmel, stand) {
  blende(teile["himmel-tag"], strecke(stand, ...daten.tag) * (1 - strecke(stand, ...daten.tagAus)));
  blende(teile["himmel-abend"], strecke(stand, ...daten.abend));
  blende(teile["himmel-nacht"], strecke(stand, ...daten.nacht));
  blende(teile.sterne, strecke(stand, ...daten.sterne));
  const { sonne, mond } = daten;
  const [sonneX, sonneY] = himmel.sonneBei(strecke(stand, ...sonne.lauf));
  teile.sonne.style.setProperty("transform", `translate(${sonneX.toFixed(ZIFFERN)}em,${sonneY.toFixed(ZIFFERN)}em)`);
  const [mondX, mondY] = himmel.mondBei(ausklang(strecke(stand, ...mond.auf)));
  teile.mond.style.setProperty("transform", `translate(${mondX.toFixed(ZIFFERN)}em,${mondY.toFixed(ZIFFERN)}em) rotate(${mond.dreh}deg)`);
  setzeSichtbar(teile.sonne, stand < sonne.bis);
  setzeSichtbar(teile.mond, stand > mond.ab);
}

function zeigeWelt({ teile, orte, kamera, himmel }, stand) {
  const { quer, tief, zoom } = kamera.weltBei(stand);
  teile.welt.style.setProperty("transform", `translate(${quer.toFixed(LAGE_STELLEN)}em,${tief.toFixed(LAGE_STELLEN)}em) scale(${zoom.toFixed(ZOOM_STELLEN)})`);
  daten.tiefe.forEach((ebene) => {
    const element = teile[ebene.teil];
    element.style.setProperty("transform", `translateX(${(kamera.querBei(stand) * ebene.faktor).toFixed(LAGE_STELLEN)}em)`);
    element.style.setProperty("color", farbe(ebene.farben, stand));
  });
  const links = kamera.linksBei(stand);
  orte.forEach((ort) => ort.style.setProperty("visibility", Math.abs(links - Number(ort.dataset.x)) < daten.sichtweite ? "inherit" : "hidden"));
  zeigeHimmel(teile, himmel, stand);
}

function standNamen(zeiten, stand) {
  const aktiv = Object.entries(zeiten).filter(([, [von, bis]]) => stand >= von && stand < bis);
  return aktiv.map(([name]) => name).join(" ");
}

function zeigeStaende(liste, stand) {
  liste.forEach(({ element, zeiten }) => {
    const namen = standNamen(zeiten, stand);
    if ((element.dataset.stand ?? "") === namen) return;
    if (namen) element.setAttribute("data-stand", namen);
    else element.removeAttribute("data-stand");
  });
}

function nicke(nick, stand) {
  const { nick: winkel, wellen } = daten.wachen;
  return nick.reduce((summe, [von, bis]) => {
    const lauf = strecke(stand, von, bis);
    return summe + (lauf > 0 && lauf < 1 ? Math.sin(lauf * Math.PI * wellen) * winkel : 0);
  }, 0);
}

function zeigeFiguren(figuren, stand) {
  const { seite, tiefe, dreh } = daten.wachen;
  figuren.forEach(({ element, wach, nick }) => {
    const munter = wach ? glatt(strecke(stand, wach[0], wach[1])) * (1 - glatt(strecke(stand, wach[2], wach[3]))) : 1;
    const lage = `translate(${(seite * (1 - munter)).toFixed(ZIFFERN)}em,${(tiefe * (1 - munter)).toFixed(ZIFFERN)}em)`;
    element.style.setProperty("transform", `${lage} rotate(${(dreh * (1 - munter) + nicke(nick, stand)).toFixed(ZIFFERN)}deg)`);
  });
}

function zeigeStatisten(statisten, stand) {
  const [ein, voll, halb, aus2] = daten.hoert;
  const hoert = glatt(strecke(stand, ein, voll)) * (1 - glatt(strecke(stand, halb, aus2)));
  statisten.forEach((element) => element.style.setProperty("transform", `rotate(${(Number(element.dataset.neigung) * hoert).toFixed(ZIFFERN)}deg)`));
}

function lageFuer(fassung) {
  const { hoch, ...lage } = LAGEN[fassung];
  return hoch && matchMedia(HOCHKANT_WIE_IN_DESKTOP_CSS).matches ? { ...lage, ...hoch } : lage;
}

function setzeLage(element, lage, rahmenBreite) {
  element.style.setProperty("left", `${imRahmen(lage.x, rahmenBreite).toFixed(LAGE_STELLEN)}em`);
  element.style.setProperty("top", `${lage.y}em`);
  element.style.setProperty("width", `${lage.breite}em`);
}

function zeigeFenster(element, lage, stand) {
  const offen = ausklang(strecke(stand, ...lage.ein)) * (1 - glatt(strecke(stand, ...lage.aus)));
  element.style.setProperty("visibility", offen > SICHTBAR_AB ? "visible" : "hidden");
  element.style.setProperty("transform", `translateX(${(-(1 - offen) * lage.weg).toFixed(ZIFFERN)}em) rotate(${((1 - offen) * lage.kipp).toFixed(ZIFFERN)}deg)`);
}

function zeigeZettel(element, { hoch, zeigt }, stand) {
  const { dreh, kipp } = daten.zettel;
  const unten = Math.max(...zeigt.map(([von, voll, leer, bis]) => ausklang(strecke(stand, von, voll)) * (1 - glatt(strecke(stand, leer, bis)))));
  element.style.setProperty("visibility", unten > SICHTBAR_AB ? "visible" : "hidden");
  element.style.setProperty("transform", `translateY(${(-(1 - unten) * hoch).toFixed(ZIFFERN)}em) rotate(${(dreh + (1 - unten) * kipp).toFixed(ZIFFERN)}deg)`);
}

function setzeKlassen(box) {
  const kopf = document.documentElement;
  const oben = box.top <= 0;
  const unten = box.bottom <= innerHeight;
  kopf.classList.toggle("fahrt-an", oben && !unten);
  kopf.classList.toggle("fahrt-durch", oben);
  kopf.classList.toggle("fahrt-zu", unten);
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

function dieStaende(section) {
  return daten.staende.map((eintrag) => ({ ...eintrag, element: section.querySelector(`[data-teil="${eintrag.teil}"]`) }));
}

function dieFiguren(section) {
  return daten.figuren.map((eintrag) => ({
    ...eintrag,
    nick: eintrag.nick ?? [],
    element: section.querySelector(`[data-teil="${eintrag.ort}"] [data-teil="${eintrag.teil}"]`),
  }));
}

class Geschichte {
  constructor(section, fassung) {
    this.section = section;
    this.fassung = fassung;
    this.staende = dieStaende(section);
    this.figuren = dieFiguren(section);
    this.statisten = [...section.querySelectorAll("[data-neigung]")];
    this.teile = teileDerSection(section);
    this.vorn = this.teile.vorn;
    this.blasen = blasenDerSection(section);
    this.orte = [...section.querySelectorAll("[data-x]")];
    this.kamera = neueKamera(section.querySelector(".f-r"), this.teile.welt);
    this.himmel = neuerHimmel({ "mass": this.kamera.mass, "uhr": this.teile.uhr, "sterne": [...this.teile.sterne.children], "schluss": this.teile.schluss });
    this.bote = neuerBote(this.teile.bote, this);
    this.fuehrungsdaten = { "g": 0, "x": 0, "y": 0, "w": 0, "rot": 0, "luft": 0, "nach": () => {} };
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
    zeigeWelt(this, stand);
    zeigeStaende(this.staende, stand);
    zeigeFiguren(this.figuren, stand);
    zeigeStatisten(this.statisten, stand);
    zeigeFenster(this.teile["hermes-fenster"], this.lage.fenster, stand);
    zeigeZettel(this.teile.gastmahl, this.lage.zettel, stand);
    this.bote.zeige(stand);
    if (this.teile.weiter) setzeDeckkraft(this.teile.weiter, 1 - strecke(stand, ...daten.weiter));
    if (this.teile.scrollen) setzeDeckkraft(this.teile.scrollen, 1 - strecke(stand, ...daten.scrollen));
    setzeDeckkraft(this.teile.titel, 1 - strecke(stand, ...daten.titel));
    setzeDeckkraft(this.teile.schluss, strecke(stand, ...daten.schluss));
    klappe(this.teile.skip, this.fest && stand > daten.skip[0] && stand < daten.skip[1]);
  }

  schritt(jetzt) {
    const dt = Math.max(0, Math.min(daten.maxDt, (jetzt - this.zuletzt) / SEKUNDE_MS));
    this.zuletzt = jetzt;
    const neu = this.stand < 0 ? this.ziel : this.stand + (this.ziel - this.stand) * (1 - Math.exp(-dt * daten.gleiten));
    const stand = Math.abs(neu - this.ziel) < GLEICH ? this.ziel : neu;
    this.zeige(stand);
    this.laeuft = stand !== this.ziel;
    if (this.laeuft) this.naechstesBild();
  }

  naechstesBild() {
    requestAnimationFrame((jetzt) => this.schritt(jetzt));
  }

  anfordern() {
    if (this.laeuft) return;
    this.laeuft = true;
    this.zuletzt = performance.now();
    this.naechstesBild();
  }

  merkeRichtung() {
    if (Math.abs(scrollY - this.letzterStand) <= RICHTUNG_PX) return;
    this.rauf = scrollY < this.letzterStand;
    this.letzterStand = scrollY;
  }

  messe() {
    const { section, vorn } = this;
    section.style.setProperty("--pa", `${section.getBoundingClientRect().top + scrollY + vorn.offsetTop}px`);
    section.style.setProperty("--pl", `${Math.max(1, section.offsetHeight - this.teile.buehne.offsetHeight)}px`);
    this.lage = lageFuer(this.fassung);
    this.kamera.messe(this.lage);
    this.himmel.messe(this.lage);
    this.bote.messe(this.lage);
    const rahmenBreite = this.kamera.mass.breite;
    setzeLage(this.teile["hermes-fenster"], this.lage.fenster, rahmenBreite);
    setzeLage(this.teile.gastmahl, this.lage.zettel, rahmenBreite);
  }

  lies() {
    const box = this.section.getBoundingClientRect();
    if (box.height === 0) return;
    const anteil = (-box.top - this.vorn.offsetTop) / Math.max(1, box.height - this.teile.buehne.offsetHeight);
    this.fest = anteil >= 0 && anteil < 1;
    const roh = standBei(this.weg, klemme(anteil));
    this.ziel = this.ruhig ? rastein(daten.ruhig, roh) : roh;
    this.merkeRichtung();
    setzeKlassen(box);
    const drueber = Math.max(0, -box.top - this.vorn.offsetTop - (box.height - this.teile.buehne.offsetHeight));
    blende(this.teile.vorn, 1 - strecke(drueber, 0, AUS_PX));
    if (this.ruhig || this.stand < 0) this.zeige(this.ziel);
    else this.anfordern();
  }

  fuehrung() {
    const bild = this.section.querySelector(".f-r").getBoundingClientRect();
    const section = this.section.getBoundingClientRect();
    const { em } = this.kamera.mass;
    const [links, oben, dreh, groesse] = this.bote.lageBei(this.stand);
    const hoehe = innerHeight;
    const von = klemme(1 - section.top / (FUEHRUNG.ein * hoehe));
    const bis = klemme((section.bottom - FUEHRUNG.aus[0] * hoehe) / (FUEHRUNG.aus[1] * hoehe));
    const fracht = this.bote.frachtBei(this.stand);
    const ergebnis = Object.assign(this.fuehrungsdaten, { "g": von * bis, "x": bild.left + links * em, "y": bild.top + oben * em, "w": FUEHRUNG.fuss * em * groesse, "rot": dreh, "luft": this.bote.luftBei(this.stand) });
    ergebnis.nach = (...ziel) => {
      if (fracht <= FRACHT_MIN) return;
      const [zielX, zielY, zielDreh, zielBreite] = ergebnis.g < IM_BILD ? [ergebnis.x, ergebnis.y, ergebnis.rot, ergebnis.w] : ziel;
      this.bote.setze([(zielX - bild.left) / em, (zielY - bild.top) / em, zielDreh, zielBreite / (FUEHRUNG.fuss * em) * fracht]);
    };
    return ergebnis;
  }

  ueberspringen() {
    const box = this.section.getBoundingClientRect();
    const ziel = this.rauf ? box.top + scrollY - innerHeight : box.bottom + scrollY;
    scrollTo({ top: Math.max(0, ziel), behavior: "instant" });
  }

  starte() {
    const neuLesen = () => this.lies();
    const neuMessen = () => {
      this.messe();
      this.lies();
    };
    document.addEventListener("scroll", neuLesen, { passive: true });
    addEventListener("resize", neuMessen);
    document.fonts?.ready.then(neuMessen);
    document.addEventListener(LANG_EVENT, () => {
      this.messe();
      this.zeige(this.stand);
    });
    this.medium.addEventListener("change", () => {
      this.ruhig = this.medium.matches;
      this.lies();
    });
    this.teile.skip.addEventListener("click", () => this.ueberspringen());
    this.messe();
    this.lies();
  }
}

export function starte(fassung) {
  const section = document.querySelector(`[data-geschichte="${fassung}"]`);
  if (!section) return null;
  const geschichte = new Geschichte(section, fassung);
  geschichte.starte();
  return geschichte;
}
