import { glatt, klemme } from "../../geschichte/rechnen.js";
import { ASSISTENT_EVENT } from "../assistenten.js";

const HALB = 0.5;
const LUFT_JE_BOGEN = 2.4;

export const mische = (von, nach, anteil) => von + (nach - von) * anteil;
export const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
export const luftBei = (anteil) => Math.min(1, LUFT_JE_BOGEN * bogenBei(anteil));
export const naehere = (dt, tempo) => 1 - Math.exp(-dt * tempo);

export function mischeLage(von, nach, anteil) {
  return {
    links: mische(von.links, nach.links, anteil),
    oben: mische(von.oben, nach.oben, anteil),
    breite: mische(von.breite, nach.breite, anteil),
    dreh: mische(von.dreh, nach.dreh, anteil),
  };
}

export function neuerNamensplatz(fassung, { mass, zielBei }) {
  const anrufer = fassung.querySelector("[data-anrufer]");
  const name = anrufer.querySelector(".ki-name");
  let ort = null;
  return (dt) => {
    const [links, oben] = zielBei(name, anrufer.dataset.anrufer);
    const ziel = [links, oben + scrollY];
    ort = (ort ?? ziel).map((wert, achse) => mische(wert, ziel[achse], naehere(dt, mass.nachfuehren)));
    const breite = parseFloat(getComputedStyle(name).fontSize) * mass.breiteJeSchrift;
    return { links: ort[0], oben: ort[1] - scrollY, breite, dreh: mass.dreh };
  };
}

export function neuerAuftakt(logo, { mass, beimAbheben }) {
  const start = performance.now();
  let anteil = 0;
  let ort = null;
  const miss = () => {
    const box = logo.getBoundingClientRect();
    ort = { links: box.left + box.width * HALB, oben: box.bottom + scrollY, breite: box.width, dreh: mass.logoDreh };
  };
  const fliege = (lage, jetzt, dt) => {
    if (anteil === 0) miss();
    if (anteil === 0 && (scrollY > mass.scrollPx || jetzt - start > mass.warteMs)) beimAbheben();
    else if (anteil === 0) return { ...ort, oben: ort.oben - scrollY, luft: 0 };
    anteil = Math.min(1, anteil + dt / mass.dauer);
    const vomLogo = mischeLage({ ...ort, oben: ort.oben - scrollY }, lage, glatt(anteil));
    const ganzImBild = Math.min(vomLogo.oben, vomLogo.breite * mass.hoeheJeBreite);
    return { ...vomLogo, oben: Math.max(ganzImBild, vomLogo.oben - bogenBei(anteil) * mass.bogen), luft: Math.max(lage.luft, luftBei(anteil)) };
  };
  return { fliege, istVorbei: () => anteil === 1 };
}

export function neuerSprung(fassung, { mass, signal }) {
  let gewechselt = -Infinity;
  fassung.addEventListener(ASSISTENT_EVENT, () => (gewechselt = performance.now()), { signal });
  return (lage, jetzt) => {
    const bogen = bogenBei(klemme((jetzt - gewechselt) / mass.dauer));
    return { ...lage, oben: lage.oben - bogen * mass.hoehe * lage.breite, luft: Math.max(lage.luft, mass.luft * bogen) };
  };
}
