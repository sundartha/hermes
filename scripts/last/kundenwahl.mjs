import { ANTEILE } from "./arten.mjs";

const PROZENT = 100;

export function bestandAnzahl(bestandskunden) {
  return (bestandskunden?.bereiche ?? []).reduce((summe, { kunden }) => summe + kunden, 0);
}

export function bestandsnummerAn({ bereiche }, stelle) {
  let rest = stelle;
  for (const { ab, kunden } of bereiche) {
    if (rest < kunden) return ab + rest;
    rest -= kunden;
  }
  return undefined;
}

function neueVor(iteration) {
  return Math.floor((iteration * ANTEILE.neukundenProzent) / PROZENT);
}

export function waehleKunde(iteration, bestandskunden) {
  const anzahl = bestandAnzahl(bestandskunden);
  if (anzahl === 0) return { istNeu: true, nummerInGruppe: iteration };
  const neue = neueVor(iteration);
  if (neueVor(iteration + 1) > neue) return { istNeu: true, nummerInGruppe: neue };
  const nummerInGruppe = iteration - neue;
  return { istNeu: false, nummerInGruppe, bestandsnummer: bestandsnummerAn(bestandskunden, (bestandskunden.start + nummerInGruppe) % anzahl) };
}
