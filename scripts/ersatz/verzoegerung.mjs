import { createHash } from "node:crypto";

import { findeInRouten } from "./hilfe.mjs";
import { WARTEZEITEN } from "./wartezeiten.mjs";

const STARTWERT = "hermes-ersatz-5";
const P95_IN_STANDARDABWEICHUNGEN = 1.645;
const ZUFALL_BYTES = 6;
const ZUFALL_WERTE = 281_474_976_710_656;
const BOX_MULLER_FAKTOR = 2;

function standardnormal(anbieter, nummer) {
  const summe = createHash("sha256").update(`${STARTWERT}:${anbieter}:${nummer}`).digest();
  const [radius, winkel] = [0, ZUFALL_BYTES].map((stelle) => (summe.readUIntBE(stelle, ZUFALL_BYTES) + 1) / ZUFALL_WERTE);
  return Math.sqrt(-BOX_MULLER_FAKTOR * Math.log(radius)) * Math.cos(BOX_MULLER_FAKTOR * Math.PI * winkel);
}

function zieheMs({ medianMs, p95Ms }, abweichung) {
  const sigma = Math.log(p95Ms / medianMs) / P95_IN_STANDARDABWEICHUNGEN;
  return medianMs * Math.exp(sigma * abweichung);
}

export function erzeugeVerzoegerung(werte) {
  const ausnahmen = new Map(Object.entries(WARTEZEITEN).map(([anbieter, { wege }]) => [anbieter, findeInRouten(wege.map((zeile) => [zeile, zeile]))]));
  const nummern = new Map();
  return {
    beginneVonVorn: () => nummern.clear(),
    naechsteMs(anbieter, methode, pfad) {
      if (werte.wartezeiten === "aus") return 0;
      const nummer = nummern.get(anbieter) ?? 0;
      nummern.set(anbieter, nummer + 1);
      const zeile = ausnahmen.get(anbieter)(methode, pfad)?.ziel ?? WARTEZEITEN[anbieter].standard;
      return zieheMs(zeile, standardnormal(anbieter, nummer));
    },
  };
}
