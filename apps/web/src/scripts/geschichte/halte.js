import { strecke } from "./rechnen.js";

const RUNDUNG = 0.002;
const ANGEKOMMEN = 0.01;
const NAH = 0.15;
const BLASEN_GANZ_DA = 0.005;
const BLASEN_WEG = 0.05;

const abstand = (wo) => Math.abs(wo - Math.round(wo));

export const eingerastet = (wo) => (abstand(wo) <= RUNDUNG ? Math.round(wo) : wo);

export function nachbarn(wo, staende) {
  const von = Math.min(Math.floor(wo), staende.length - 1);
  return [staende[von], staende[Math.min(von + 1, staende.length - 1)]];
}

export function standBei(wo, staende) {
  const [von, bis] = nachbarn(wo, staende);
  return von + (bis - von) * (wo - Math.floor(wo));
}

export function haltBei(wo, bisher) {
  const naechster = Math.round(wo);
  return abstand(wo) <= (naechster === bisher ? NAH : ANGEKOMMEN) ? naechster : null;
}

export const blasenBei = (wo) => 1 - strecke(abstand(wo), BLASEN_GANZ_DA, BLASEN_WEG);
