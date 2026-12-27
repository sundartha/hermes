import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { ASSISTENT_EVENT } from "../assistenten.js";

const HALB = 0.5;
const SEKUNDE_MS = 1000;
const LUFT_JE_BOGEN = 2.4;

export const mische = (von, nach, anteil) => von + (nach - von) * anteil;
export const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
export const luftBei = (anteil) => Math.min(1, LUFT_JE_BOGEN * bogenBei(anteil));
export const naehere = (dt, tempo) => 1 - Math.exp(-dt * tempo);

export function neuerNamensplatz(fassung, { mass, zielBei }) {
  const anrufer = fassung.querySelector("[data-anrufer]");
  const name = anrufer.querySelector(".ki-name");
  let ort = null;
  let zuletzt = 0;
  return (jetzt) => {
    const dt = Math.max(0, jetzt - zuletzt) / SEKUNDE_MS;
    zuletzt = jetzt;
    const [links, oben] = zielBei(name, anrufer.dataset.anrufer);
    const ziel = [links, oben + scrollY];
    ort = (ort ?? ziel).map((wert, achse) => mische(wert, ziel[achse], naehere(dt, mass.nachfuehren)));
    const breite = parseFloat(getComputedStyle(name).fontSize) * mass.breiteJeSchrift;
    const ueberDenBuchstaben = Math.min(Math.abs(links - ort[0]), mass.hoechstensAnheben * breite);
    return { links: ort[0], oben: ort[1] - scrollY - ueberDenBuchstaben, breite, dreh: mass.dreh };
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
    const [quer, tief] = [glatt(strecke(anteil, mass.querVon, mass.querBis)), glatt(strecke(anteil, 0, mass.tiefBis))];
    const schwung = bogenBei(strecke(anteil, mass.querVon, 1)) * mass.bogen * lage.breite;
    return {
      links: mische(ort.links, lage.links, quer),
      oben: mische(ort.oben - scrollY, lage.oben, tief) - schwung,
      breite: mische(ort.breite, lage.breite, tief) * (1 - mass.kleiner * bogenBei(anteil)),
      dreh: mische(mass.logoDreh, lage.dreh, quer),
      luft: Math.max(lage.luft, luftBei(anteil)),
    };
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
