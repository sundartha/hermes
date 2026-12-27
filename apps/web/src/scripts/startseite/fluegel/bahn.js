import daten from "../../../lib/startseite/fluegel.json";
import { glatt, strecke } from "../../geschichte/rechnen.js";
import { halteUnterAnmelden } from "./decke.js";
import { bogenBei, luftBei, mische, mischeLage, naehere, neuerAuftakt, neuerNamensplatz, neuerSprung } from "./start.js";

const MASS = daten.bahn;

function amEndeDesNamens(name, anrufer) {
  const box = name.getBoundingClientRect();
  return [box.left + box.width * MASS.name.quer, box.top + box.height * MASS.name.hoch[anrufer]];
}

export function knoechelplatz(buehne) {
  const { knoechel: platz } = MASS;
  const box = buehne.getBoundingClientRect();
  return { links: box.left + box.width * platz.quer, oben: box.top + box.height * platz.hoch, breite: box.width * platz.breite, dreh: platz.dreh };
}

function wegBei(name, { knoechel, schutzOben }, hoeheJeBreite) {
  const { anteil, unten } = MASS.ankunft;
  const abflug = name.oben - name.breite * hoeheJeBreite - MASS.abflug;
  const ankunft = Math.min(schutzOben, knoechel.oben - Math.min(anteil * innerHeight, innerHeight - unten));
  return strecke(0, abflug, ankunft);
}

export function zwischen(start, knoechel, { weg, hoeheJeBreite }) {
  const { bogen, fenster } = MASS;
  const luft = luftBei(weg);
  const imFenster = (platz) => {
    const oben = platz.breite * hoeheJeBreite + fenster.oben;
    const gehalten = Math.max(oben, Math.min(innerHeight - fenster.unten, platz.oben));
    return { ...platz, oben: mische(platz.oben, gehalten, Math.min(1, luft * fenster.luft)) };
  };
  const [von, nach] = [imFenster(start), imFenster(knoechel)];
  const strecken = Math.hypot(nach.links - von.links, nach.oben - von.oben);
  const lage = mischeLage(von, nach, glatt(weg));
  const hoehe = Math.max(bogen.min, Math.min(bogen.max, strecken * bogen.anteil));
  return { ...lage, oben: lage.oben - bogenBei(weg) * hoehe, luft };
}

export function neuesGleiten() {
  let weg = null;
  return (ziel, dt) => {
    weg = mische(weg ?? ziel, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    return weg;
  };
}

function folgeGeschichte(lage, fuehrung) {
  if (!fuehrung || fuehrung.g <= 0) return lage;
  const anteil = glatt(fuehrung.g);
  const ziel = { links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot };
  return { ...mischeLage(lage, ziel, anteil), luft: Math.max(mische(lage.luft, fuehrung.luft, anteil), luftBei(fuehrung.g)) };
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const namensplatz = neuerNamensplatz(fassung, { mass: MASS.name, zielBei: amEndeDesNamens });
  const buehne = fassung.querySelector(".sw-buehne");
  const schutz = buehne.closest("section");
  const auftakt = neuerAuftakt(logo, { mass: MASS.auftakt, beimAbheben });
  const huepfe = neuerSprung(fassung, { mass: MASS.wechsel, signal });
  const gleite = neuesGleiten();

  const beginne = (lage, weg, { jetzt, dt }) => {
    if (!auftakt.istVorbei()) return auftakt.fliege(lage, jetzt, dt);
    return weg < MASS.wechsel.nurBis ? huepfe(lage, jetzt) : lage;
  };

  return (jetzt, dt, fuehrung) => {
    const [name, knoechel] = [namensplatz(dt), knoechelplatz(buehne)];
    const weg = gleite(wegBei(name, { knoechel, schutzOben: schutz.getBoundingClientRect().top }, hoeheJeBreite), dt);
    const lage = zwischen(name, knoechel, { weg, hoeheJeBreite });
    return folgeGeschichte(halteUnterAnmelden(beginne(lage, weg, { jetzt, dt }), hoeheJeBreite), fuehrung);
  };
}
