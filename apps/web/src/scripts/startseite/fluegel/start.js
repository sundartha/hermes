import { merkbar } from "../../geschichte/masse.js";
import { glatt, klemme, strecke } from "../../geschichte/rechnen.js";
import { ASSISTENT_EVENT } from "../assistenten.js";

const HALB = 0.5;
const SEKUNDE_MS = 1000;
const LUFT_JE_BOGEN = 2.4;

export const mische = (von, nach, anteil) => von + (nach - von) * anteil;
export const bogenBei = (anteil) => Math.sin(Math.PI * anteil);
export const luftBei = (anteil) => Math.min(1, LUFT_JE_BOGEN * bogenBei(anteil));
export const naehere = (dt, tempo) => 1 - Math.exp(-dt * tempo);

const ueberDenBuchstaben = (nochQuer, breite, hoechstens) => Math.min(Math.abs(nochQuer), hoechstens * breite);

const seitenstelle = merkbar(() => scrollY);
export const schriftgroesse = merkbar((element) => parseFloat(getComputedStyle(element).fontSize));

export function neuerNamensplatz(fassung, { mass, zielBei }) {
  const anrufer = fassung.querySelector("[data-anrufer]");
  const name = anrufer.querySelector(".ki-name");
  let ort = null;
  let zuletzt = 0;
  return (jetzt) => {
    const dt = Math.max(0, jetzt - zuletzt) / SEKUNDE_MS;
    zuletzt = jetzt;
    const [links, oben] = zielBei(name, anrufer.dataset.anrufer);
    const ziel = [links, oben + seitenstelle()];
    ort = (ort ?? ziel).map((wert, achse) => mische(wert, ziel[achse], naehere(dt, mass.nachfuehren)));
    const breite = schriftgroesse(name) * mass.breiteJeSchrift;
    return { links: ort[0], oben: ort[1] - seitenstelle() - ueberDenBuchstaben(links - ort[0], breite, mass.hoechstensAnheben), breite, dreh: mass.dreh };
  };
}

export function neuerAuftakt(logo, { mass, beimAbheben }) {
  const start = performance.now();
  let anteil = 0;
  let abgehoben = null;
  let ort = null;
  const miss = () => {
    const box = logo.getBoundingClientRect();
    ort = { links: box.left + box.width * HALB, oben: box.bottom + scrollY, breite: box.width, dreh: mass.logoDreh };
  };
  const fliege = (lage, jetzt) => {
    if (abgehoben === null) {
      miss();
      if (scrollY <= mass.scrollPx && jetzt - start <= mass.warteMs) return { ...ort, oben: ort.oben - scrollY, luft: 0 };
      abgehoben = jetzt;
      beimAbheben();
    }
    anteil = klemme((jetzt - abgehoben) / SEKUNDE_MS / mass.dauer);
    const [quer, tief] = [glatt(strecke(anteil, mass.querVon, mass.querBis)), glatt(strecke(anteil, 0, mass.tiefBis))];
    const links = mische(ort.links, lage.links, quer);
    const breite = mische(ort.breite, lage.breite, tief) * (1 - mass.kleiner * bogenBei(anteil));
    const schwung = Math.max(bogenBei(strecke(anteil, mass.querVon, 1)) * mass.bogen * lage.breite, tief * ueberDenBuchstaben(lage.links - links, breite, mass.hoechstensAnheben));
    return {
      links,
      oben: mische(ort.oben - seitenstelle(), lage.oben, tief) - schwung,
      breite,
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
