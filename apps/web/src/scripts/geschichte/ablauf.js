import { LANG_EVENT, t } from "../../lib/i18n.js";
import daten from "../../lib/geschichte/ablauf.json";
import desktop from "../../lib/geschichte/desktop.json";
import { ausklang, glatt, klemme, spur, strecke } from "./rechnen.js";
import { gemesseneAnker } from "./anker.js";
import { neueAnrufkarte } from "./anrufkarte.js";
import { neueBlasen } from "./blasen.js";
import { neueFahrt } from "./fahrt.js";
import { kartenOffenBei, schlussBei, zeigeFenster, zeigeZettel } from "./einblendungen.js";
import { neuerBote } from "./bote.js";
import { neueKamera } from "./kamera.js";
import { neuerHimmel } from "./himmel.js";
import { zeigeNurGanze } from "./statisten.js";
import { neueSzenen } from "./szenen.js";

const HOCHKANT_WIE_IN_DESKTOP_CSS = "(max-aspect-ratio: 1/1)";

const RUHIG_MEDIUM = "(prefers-reduced-motion: reduce)";
const LETZTER_HALT = daten.szenen.length - 1;
const SEKUNDE_MS = 1000;
const RICHTUNG_PX = 4;
const GLEICH = 0.0001;
const SICHTBAR_AB = 0.002;
const LAENGSTES_BILD_MS = 250;
const BILD_STEHT_BIS = 0.01;
const BILD_FAEHRT_AB = 0.03;
const MINUTEN_JE_STUNDE = 60;
const FUENFERSCHRITTE_JE_STUNDE = 12;
const FUENF = 5;
const ZIFFERN = 2;
const AUS_ANTEIL = 0.3;
const RUNDUNG_PX = 1;
const LAGE_STELLEN = 3;
const IM_SCHLAFZIMMER = 0.18;
const MUNTER_AB = 0.2;
const SZENE_BEIM_KOCH = 2;
const KOCH_IN_DER_NAEHE = 0.03;
const ZOOM_STELLEN = 4;
const FUEHRUNG_AUS_ANFANG = 0.45;
const FUEHRUNG_AUS_LAENGE = 0.55;
const FRACHT_MIN = 0.01;
const IM_BILD = 0.999;
const FUEHRUNG = { fuss: 10, ein: 0.5, aus: [FUEHRUNG_AUS_ANFANG, FUEHRUNG_AUS_LAENGE] };

const klappe = (element, an) => element.classList.toggle("da", an);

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

function zeigeUhr({ teile, telefonuhren }, stand) {
  const minuten = Math.round(spur(daten.uhr, stand) * FUENFERSCHRITTE_JE_STUNDE) * FUENF;
  const ziffern = (zahl) => String(zahl).padStart(ZIFFERN, "0");
  const uhrzeit = `${ziffern(Math.floor(minuten / MINUTEN_JE_STUNDE))}:${ziffern(minuten % MINUTEN_JE_STUNDE)}`;
  [teile.uhrzeit, ...telefonuhren].forEach((uhr) => uhr.textContent === uhrzeit || uhr.replaceChildren(uhrzeit));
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

const setzeSichtbar = (element, an) => element.style.setProperty("visibility", an ? "inherit" : "hidden");

function zeigeHimmel({ teile, himmel, lage }, stand) {
  blende(teile["himmel-tag"], strecke(stand, ...daten.tag) * (1 - strecke(stand, ...daten.tagAus)));
  blende(teile["himmel-abend"], strecke(stand, ...daten.abend));
  blende(teile["himmel-nacht"], strecke(stand, ...daten.nacht));
  blende(teile.sterne, strecke(stand, ...daten.sterne));
  const { sonne, mond } = daten;
  const [sonneX, sonneY] = himmel.sonneBei(strecke(stand, ...sonne.lauf));
  teile.sonne.style.setProperty("transform", `translate(${sonneX.toFixed(ZIFFERN)}em,${sonneY.toFixed(ZIFFERN)}em)`);
  const [mondX, mondY] = himmel.mondBei(ausklang(strecke(stand, ...mond.auf)), schlussBei(lage.zettel, stand));
  teile.mond.style.setProperty("transform", `translate(${mondX.toFixed(ZIFFERN)}em,${mondY.toFixed(ZIFFERN)}em) rotate(${mond.dreh}deg)`);
  blende(teile.sonne, 1 - strecke(stand, ...sonne.aus));
  setzeSichtbar(teile.mond, stand > mond.ab);
}

function zeigeWelt({ teile, orte, kamera, himmel, lage }, stand) {
  const { quer, tief, zoom } = kamera.weltBei(stand);
  teile.welt.style.setProperty("transform", `translate(${quer.toFixed(LAGE_STELLEN)}em,${tief.toFixed(LAGE_STELLEN)}em) scale(${zoom.toFixed(ZOOM_STELLEN)})`);
  daten.tiefe.forEach((ebene) => {
    const element = teile[ebene.teil];
    element.style.setProperty("transform", `translateX(${(kamera.querBei(stand) * ebene.faktor).toFixed(LAGE_STELLEN)}em)`);
    element.style.setProperty("color", farbe(ebene.farben, stand));
  });
  const links = kamera.linksBei(stand);
  orte.forEach((ort) => ort.style.setProperty("visibility", Math.abs(links - Number(ort.dataset.x)) < daten.sichtweite ? "inherit" : "hidden"));
  zeigeHimmel({ teile, himmel, lage }, stand);
}

function standNamen(zeiten, stand) {
  const aktiv = Object.entries(zeiten).filter(([, [von, bis]]) => stand >= von && stand < bis);
  return aktiv.map(([name]) => name).join(" ");
}

function standBeimKoch(szenen, stand) {
  const gespraech = szenen.standDerSzene(SZENE_BEIM_KOCH);
  const { ab } = daten.szenen[SZENE_BEIM_KOCH];
  if (gespraech > ab) return gespraech;
  return Math.abs(stand - ab) > KOCH_IN_DER_NAEHE ? 0 : ab;
}

function zeigeStaende(liste, standVon) {
  liste.forEach((eintrag) => {
    const { element, zeiten } = eintrag;
    const namen = standNamen(zeiten, standVon(eintrag));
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
    element.classList.toggle("ist-wach", munter > MUNTER_AB);
  });
}

function zeigeStatisten(statisten, stand) {
  const [ein, voll, halb, aus2] = daten.hoert;
  const hoert = glatt(strecke(stand, ein, voll)) * (1 - glatt(strecke(stand, halb, aus2)));
  statisten.forEach((element) => element.style.setProperty("transform", `rotate(${(Number(element.dataset.neigung) * hoert).toFixed(ZIFFERN)}deg)`));
}

function lageFuerDasFenster() {
  const { hoch, ...lage } = desktop;
  return matchMedia(HOCHKANT_WIE_IN_DESKTOP_CSS).matches ? { ...lage, ...hoch } : lage;
}

function setzeKlassen(box) {
  const kopf = document.documentElement;
  const oben = box.top <= 0;
  const unten = box.bottom <= innerHeight;
  kopf.classList.toggle("fahrt-an", oben && !unten);
  kopf.classList.toggle("fahrt-durch", oben);
  kopf.classList.toggle("fahrt-zu", unten);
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
    this.telefonuhren = [...section.querySelectorAll("[data-uhr]")];
    this.orte = [...section.querySelectorAll("[data-x]")];
    this.rahmen = section.querySelector(".f-r");
    this.fahrt = neueFahrt();
    this.kamera = neueKamera(this.rahmen, this.teile.welt, this.fahrt);
    this.blasen = neueBlasen(section, this.kamera);
    this.himmel = neuerHimmel({ "mass": this.kamera.mass, "uhr": this.teile.uhr, "sterne": [...this.teile.sterne.children], "schluss": this.teile.schluss });
    this.anrufkarte = neueAnrufkarte(this.teile);
    this.bote = neuerBote(this.teile.bote, this);
    this.szenen = neueSzenen(daten.szenen, this.teile, { fahrt: this.fahrt, fahreZu: (nummer) => this.fahreZu(nummer), beimAnstellen: () => this.anfordern() });
    this.fahreZu = () => {};
    this.fuehrungsdaten = { "g": 0, "x": 0, "y": 0, "w": 0, "rot": 0, "luft": 0, "nach": () => {} };
    this.medium = matchMedia(RUHIG_MEDIUM);
    this.ruhig = this.medium.matches;
    this.stand = -1;
    this.ziel = 0;
    this.zuletzt = 0;
    this.letzterStand = scrollY;
    this.rauf = false;
    this.fest = false;
    this.laeuft = false;
    this.veraltet = true;
  }

  zeige(stand) {
    this.stand = stand;
    this.veraltet = false;
    const bildFaehrt = strecke(Math.abs(stand - this.ziel), BILD_STEHT_BIS, BILD_FAEHRT_AB);
    const beimKoch = standBeimKoch(this.szenen, stand);
    const karteOffen = kartenOffenBei(this.lage.fenster, stand, this.fahrt);
    this.blasen.zeige(this.szenen.gesagtBis(stand), this.szenen.blasen() * (1 - bildFaehrt));
    zeigeUhr(this, stand);
    zeigeOrt(this.teile, stand);
    zeigeWelt(this, stand);
    zeigeStaende(this.staende, ({ teil }) => (teil === "hermes-fenster" ? beimKoch : stand));
    this.anrufkarte.zeige(beimKoch, karteOffen);
    zeigeFiguren(this.figuren, stand);
    zeigeStatisten(this.statisten, stand);
    zeigeFenster(this.teile, this.lage.fenster, karteOffen);
    zeigeZettel(this.teile, this.lage.zettel, stand);
    this.bote.zeige(stand);
    setzeDeckkraft(this.teile.scrollen, 1 - strecke(stand, ...daten.scrollen));
    setzeDeckkraft(this.teile.titel, 1 - strecke(stand, ...daten.titel));
    setzeDeckkraft(this.teile.schluss, strecke(stand, ...daten.schluss));
    klappe(this.teile.skip, this.fest && stand > daten.skip[0] && stand < daten.skip[1]);
    klappe(this.teile.ton, this.fest && stand < daten.skip[1]);
    const { spiel } = this.teile;
    klappe(spiel, this.fest && stand < daten.skip[1]);
    spiel.classList.toggle("beim-titel", stand < daten.skip[0]);
  }

  gleite(anteil) {
    if (this.ruhig || this.stand < 0) return this.ziel;
    const neu = this.stand + (this.ziel - this.stand) * anteil;
    return Math.abs(neu - this.ziel) < GLEICH ? this.ziel : neu;
  }

  schritt(jetzt) {
    const ms = Math.max(0, Math.min(LAENGSTES_BILD_MS, jetzt - this.zuletzt));
    this.zuletzt = jetzt;
    this.szenen.weiter(ms, this.stand === this.ziel);
    const anteil = 1 - Math.exp(-Math.min(daten.maxDt, ms / SEKUNDE_MS) * daten.gleiten);
    this.szenen.gleite(anteil);
    this.ziel = this.szenen.stand();
    const stand = this.gleite(anteil);
    if (this.veraltet || stand !== this.stand) this.zeige(stand);
    this.laeuft = stand !== this.ziel || this.szenen.laeuft();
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
    const { skip } = this.teile;
    skip.classList.toggle("rauf", this.rauf);
  }

  messe() {
    const { section, vorn } = this;
    const { buehne } = this.teile;
    const wirdGeschoben = getComputedStyle(buehne).position === "absolute";
    this.schub = { ab: section.getBoundingClientRect().top + scrollY + vorn.offsetTop, laenge: wirdGeschoben ? section.offsetHeight - buehne.offsetHeight : 0 };
    this.schiebeBuehne();
    this.fahrt.vergiss();
    this.lage = lageFuerDasFenster();
    const anker = gemesseneAnker(this);
    this.kamera.messe(this.lage, anker);
    const bettRueckt = anker.bettRuecktUm(this.kamera.mass);
    section.style.setProperty("--bett-rueckt", bettRueckt.toFixed(ZOOM_STELLEN));
    section.classList.toggle("bett-rueckt", bettRueckt < 0);
    section.style.setProperty("--zimmer-zoom", this.kamera.zoomBei(IM_SCHLAFZIMMER).toFixed(ZOOM_STELLEN));
    section.style.setProperty("--tafel-zoom", this.kamera.zoomBei(1).toFixed(ZOOM_STELLEN));
    zeigeNurGanze(this.orte, this.kamera.ausschnitte(document.documentElement.clientWidth), bettRueckt);
    this.blasen.messe(this.lage, bettRueckt);
    this.himmel.messe(this.lage);
    this.bote.messe(this.lage);
    this.anrufkarte.messe();
  }

  schiebeBuehne() {
    const { ab, laenge } = this.schub;
    const { style } = this.teile.buehne;
    if (laenge > 0) style.setProperty("transform", `translateY(${Math.max(0, Math.min(laenge, scrollY - ab))}px)`);
    else style.removeProperty("transform");
  }

  lies() {
    this.schiebeBuehne();
    const box = this.section.getBoundingClientRect();
    if (box.height === 0) return;
    this.anrufkarte.haltStillBisRuhe();
    const gescrollt = -box.top - this.vorn.offsetTop;
    const anteil = gescrollt / Math.max(1, box.height - this.teile.buehne.offsetHeight);
    this.fest = gescrollt > -RUNDUNG_PX && anteil < 1;
    if (!this.fest) this.szenen.verlasse();
    this.szenen.geheZu(klemme(anteil) * LETZTER_HALT, this.ruhig);
    this.ziel = this.szenen.stand();
    this.merkeRichtung();
    setzeKlassen(box);
    const drueber = Math.max(0, -box.top - this.vorn.offsetTop - (box.height - this.teile.buehne.offsetHeight));
    blende(this.teile.vorn, 1 - strecke(drueber, 0, AUS_ANTEIL * innerHeight));
    this.veraltet = true;
    if (this.ruhig || this.stand < 0) this.zeige(this.ziel);
    this.anfordern();
  }

  haltepunkte() {
    const { section, vorn, teile } = this;
    const anfang = section.getBoundingClientRect().top + scrollY + vorn.offsetTop;
    const laenge = section.offsetHeight - teile.buehne.offsetHeight;
    return [...daten.szenen.keys()].map((nummer) => anfang + (nummer / LETZTER_HALT) * laenge);
  }

  fuehrung() {
    const bild = this.rahmen.getBoundingClientRect();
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
    const abschnitte = [...this.section.parentElement.querySelectorAll(":scope > section")];
    const nachbar = abschnitte[abschnitte.indexOf(this.section) + (this.rauf ? -1 : 1)];
    nachbar.scrollIntoView({ block: this.rauf ? "end" : "start", behavior: "instant" });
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
      this.szenen.wiederholeSatz();
      this.messe();
      this.anrufkarte.haltStillBisRuhe();
      this.zeige(this.stand);
    });
    document.addEventListener("visibilitychange", () => document.hidden && this.szenen.wiederholeSatz());
    this.medium.addEventListener("change", () => {
      this.ruhig = this.medium.matches;
      this.lies();
    });
    this.teile.skip.addEventListener("click", () => this.ueberspringen());
    this.section.addEventListener("click", ({ target }) => target.closest("button") || this.szenen.tippe());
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
