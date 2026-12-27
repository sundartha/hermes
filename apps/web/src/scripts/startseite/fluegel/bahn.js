import daten from "../../../lib/startseite/fluegel.json";
import { glatt, strecke } from "../../geschichte/rechnen.js";
import { bogenBei, luftBei, mische, mischeLage, naehere, neuerAuftakt, neuerNamensplatz, neuerSprung } from "./start.js";

const MASS = daten.bahn;

function amEndeDesNamens(name, anrufer) {
  const box = name.getBoundingClientRect();
  return [box.left + box.width * MASS.name.quer, box.top + box.height * MASS.name.hoch[anrufer]];
}

const abschnittVon = (element) => element.closest("[data-fassung] > *");

export function neuePlaetze(fassung, plaetze) {
  const sitze = plaetze.map(({ an, ...mass }) => {
    const element = fassung.querySelector(an);
    return { element, abschnitt: abschnittVon(element), mass };
  });
  return () =>
    sitze.map(({ element, abschnitt, mass }) => {
      const box = element.getBoundingClientRect();
      return {
        links: box.left + box.width * mass.quer,
        oben: box.top + box.height * mass.hoch,
        breite: box.width * mass.breite,
        dreh: mass.dreh,
        seite: mass.seite ?? 1,
        anfang: abschnitt.getBoundingClientRect().top,
      };
    });
}

export function wegBei(plaetze, hoeheJeBreite) {
  const { anteil, unten } = MASS.ankunft;
  const seitenende = document.documentElement.scrollHeight - innerHeight - scrollY;
  const mindestens = MASS.mindestflug * innerHeight;
  let gelandet = -Infinity;
  for (const [nummer, nach] of plaetze.slice(1).entries()) {
    const von = plaetze[nummer];
    const sitztBis = Math.max(gelandet, (von.anfang ?? -Infinity) + MASS.ruhe * innerHeight);
    const imFenster = nach.oben - Math.min(anteil * innerHeight, innerHeight - unten);
    const ankunft = Math.min(Math.max(imFenster, sitztBis + mindestens), nach.anfang, seitenende);
    const hinaus = Math.max(sitztBis, von.oben - von.breite * hoeheJeBreite - MASS.abflug);
    const abflug = Math.max(gelandet, Math.min(hinaus, ankunft - mindestens));
    if (ankunft > 0) return nummer + strecke(0, abflug, ankunft);
    gelandet = ankunft;
  }
  return plaetze.length - 1;
}

export function zwischen(start, ziel, { weg, hoeheJeBreite }) {
  const { bogen, fenster } = MASS;
  const luft = luftBei(weg);
  const imFenster = (platz) => {
    const oben = platz.breite * hoeheJeBreite + fenster.oben;
    const gehalten = Math.max(oben, Math.min(innerHeight - fenster.unten, platz.oben));
    return { ...platz, oben: mische(platz.oben, gehalten, Math.min(1, luft * fenster.luft)) };
  };
  const [von, nach] = [imFenster(start), imFenster(ziel)];
  const strecken = Math.hypot(nach.links - von.links, nach.oben - von.oben);
  const lage = mischeLage(von, nach, glatt(weg));
  const seite = mische(start.seite ?? 1, ziel.seite, glatt(strecke(weg, ...MASS.wende)));
  const hoehe = Math.max(bogen.min, Math.min(bogen.max, strecken * bogen.anteil));
  return { ...lage, oben: lage.oben - bogenBei(weg) * hoehe, seite, luft };
}

export function neuesGleiten() {
  let weg = null;
  return (ziel, dt) => {
    const nah = Math.max(ziel - 1, Math.min(ziel + 1, weg ?? ziel));
    weg = mische(nah, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    return weg;
  };
}

function folgeGeschichte(lage, fuehrung) {
  if (!fuehrung || fuehrung.g <= 0) return lage;
  const anteil = glatt(fuehrung.g);
  const ziel = { links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot };
  return { ...mischeLage(lage, ziel, anteil), seite: lage.seite, luft: Math.max(mische(lage.luft, fuehrung.luft, anteil), luftBei(fuehrung.g)) };
}

export function lageBei(plaetze, weg, hoeheJeBreite) {
  const letzterStart = plaetze.slice(1).length - 1;
  const nummer = Math.min(letzterStart, Math.floor(weg));
  return zwischen(plaetze[nummer], plaetze[nummer + 1], { weg: weg - nummer, hoeheJeBreite });
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: amEndeDesNamens });
  const plaetze = neuePlaetze(fassung, MASS.plaetze);
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });
  const gleite = neuesGleiten();

  const beginne = (lage, weg, { jetzt, dt }) => {
    if (!auftakt.istVorbei()) return auftakt.fliege(lage, jetzt, dt);
    return weg < MASS.wechsel.nurBis ? huepfe(lage, jetzt) : lage;
  };

  return (jetzt, dt, fuehrung) => {
    const route = [namensplatz(dt), ...plaetze()];
    const weg = gleite(wegBei(route, hoeheJeBreite), dt);
    const lage = lageBei(route, weg, hoeheJeBreite);
    return folgeGeschichte(beginne(lage, weg, { jetzt, dt }), fuehrung);
  };
}
