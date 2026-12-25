import daten from "../../../lib/startseite/fluegel.json";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { ASSISTENT_EVENT } from "../assistenten.js";

const MASS = daten.bahn;
const HALB = 0.5;

const mische = (von, nach, anteil) => von + (nach - von) * anteil;
const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
const luftBei = (anteil) => Math.min(1, MASS.luftJeBogen * bogenBei(anteil));
export const naehere = (dt, tempo) => 1 - Math.exp(-dt * tempo);

function mischeLage(von, nach, anteil) {
  return {
    links: mische(von.links, nach.links, anteil),
    oben: mische(von.oben, nach.oben, anteil),
    breite: mische(von.breite, nach.breite, anteil),
    dreh: mische(von.dreh, nach.dreh, anteil),
  };
}

function neuerNamensplatz(fassung) {
  const { name: platz } = MASS;
  const anrufer = fassung.querySelector("[data-anrufer]");
  const name = anrufer.querySelector(".ki-name");
  let ort = null;
  return (dt) => {
    const box = name.getBoundingClientRect();
    const ziel = [box.left + box.width * platz.quer, box.top + scrollY + box.height * platz.hoch[anrufer.dataset.anrufer]];
    ort = (ort ?? ziel).map((wert, achse) => mische(wert, ziel[achse], naehere(dt, platz.nachfuehren)));
    const breite = parseFloat(getComputedStyle(name).fontSize) * platz.breiteJeSchrift;
    return { links: ort[0], oben: ort[1] - scrollY, breite, dreh: platz.dreh };
  };
}

function knoechelplatz(buehne) {
  const { knoechel: platz } = MASS;
  const box = buehne.getBoundingClientRect();
  return { links: box.left + box.width * platz.quer, oben: box.top + box.height * platz.hoch, breite: box.width * platz.breite, dreh: platz.dreh };
}

function wegBei(name, knoechel, hoeheJeBreite) {
  const { anteil, unten } = MASS.ankunft;
  const abflug = name.oben - name.breite * hoeheJeBreite - MASS.abflug;
  const ankunft = knoechel.oben - Math.min(anteil * innerHeight, innerHeight - unten);
  return strecke(0, abflug, ankunft);
}

function zwischen(name, knoechel, { weg, hoeheJeBreite }) {
  const { bogen, fenster } = MASS;
  const luft = luftBei(weg);
  const imFenster = (platz) => {
    const oben = platz.breite * hoeheJeBreite + fenster.oben;
    const gehalten = Math.max(oben, Math.min(innerHeight - fenster.unten, platz.oben));
    return { ...platz, oben: mische(platz.oben, gehalten, Math.min(1, luft * fenster.luft)) };
  };
  const [von, nach] = [imFenster(name), imFenster(knoechel)];
  const strecken = Math.hypot(nach.links - von.links, nach.oben - von.oben);
  const lage = mischeLage(von, nach, glatt(weg));
  const hoehe = Math.max(bogen.min, Math.min(bogen.max, strecken * bogen.anteil));
  return { ...lage, oben: lage.oben - bogenBei(weg) * hoehe, luft };
}

function neuerAuftakt(logo, beimAbheben) {
  const { auftakt } = MASS;
  const start = performance.now();
  let anteil = 0;
  let ort = null;
  const miss = () => {
    const box = logo.getBoundingClientRect();
    ort = { links: box.left + box.width * HALB, oben: box.bottom + scrollY, breite: box.width, dreh: MASS.logoDreh };
  };
  const fliege = (lage, jetzt, dt) => {
    if (anteil === 0) miss();
    if (anteil === 0 && (scrollY > auftakt.scrollPx || jetzt - start > auftakt.warteMs)) beimAbheben();
    else if (anteil === 0) return { ...ort, oben: ort.oben - scrollY, luft: 0 };
    anteil = Math.min(1, anteil + dt / auftakt.dauer);
    const vomLogo = mischeLage({ ...ort, oben: ort.oben - scrollY }, lage, glatt(anteil));
    return { ...vomLogo, oben: vomLogo.oben - bogenBei(anteil) * auftakt.bogen, luft: Math.max(lage.luft, luftBei(anteil)) };
  };
  return { fliege, istVorbei: () => anteil === 1 };
}

function folgeGeschichte(lage, fuehrung) {
  if (!fuehrung || fuehrung.g <= 0) return lage;
  const anteil = glatt(fuehrung.g);
  const ziel = { links: fuehrung.x, oben: fuehrung.y, breite: fuehrung.w, dreh: fuehrung.rot };
  return { ...mischeLage(lage, ziel, anteil), luft: Math.max(mische(lage.luft, fuehrung.luft, anteil), luftBei(fuehrung.g)) };
}

export function neueBahn(fassung, { logo, hoeheJeBreite, beimAbheben, signal }) {
  const { wechsel } = MASS;
  const namensplatz = neuerNamensplatz(fassung);
  const buehne = fassung.querySelector(".sw-buehne");
  const auftakt = neuerAuftakt(logo, beimAbheben);
  let weg = null;
  let gewechselt = -Infinity;
  document.addEventListener(ASSISTENT_EVENT, () => (gewechselt = performance.now()), { signal });

  const huepfe = (lage, jetzt) => {
    const anteil = klemme((jetzt - gewechselt) / wechsel.dauer);
    if (anteil === 1 || weg >= wechsel.nurBis) return lage;
    const bogen = bogenBei(anteil);
    return { ...lage, oben: lage.oben - bogen * wechsel.hoehe * lage.breite, luft: Math.max(lage.luft, wechsel.luft * bogen) };
  };

  return (jetzt, dt, fuehrung) => {
    const [name, knoechel] = [namensplatz(dt), knoechelplatz(buehne)];
    const ziel = wegBei(name, knoechel, hoeheJeBreite);
    weg = mische(weg ?? ziel, ziel, naehere(dt, MASS.gleiten));
    if (Math.abs(ziel - weg) < MASS.gleich) weg = ziel;
    const lage = zwischen(name, knoechel, { weg, hoeheJeBreite });
    const begonnen = auftakt.istVorbei() ? huepfe(lage, jetzt) : auftakt.fliege(lage, jetzt, dt);
    return folgeGeschichte(begonnen, fuehrung);
  };
}
