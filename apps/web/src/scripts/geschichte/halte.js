import { strecke } from "./rechnen.js";

const ANGEKOMMEN = 0.01;
const NAH = 0.15;
const GANZ_DA = 0.05;

const abstand = (wo) => Math.abs(wo - Math.round(wo));

export function standBei(wo, staende) {
  const von = Math.min(Math.floor(wo), staende.length - 1);
  const bis = Math.min(von + 1, staende.length - 1);
  return staende[von] + (staende[bis] - staende[von]) * (wo - von);
}

export function haltBei(wo, bisher) {
  const naechster = Math.round(wo);
  return abstand(wo) <= (naechster === bisher ? NAH : ANGEKOMMEN) ? naechster : null;
}

export const blasenBei = (wo) => 1 - strecke(abstand(wo), GANZ_DA, NAH);
