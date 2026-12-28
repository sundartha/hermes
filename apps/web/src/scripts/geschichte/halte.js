import { strecke } from "./rechnen.js";

const NAH = 0.15;
const GANZ_DA = 0.05;

const abstand = (wo) => Math.abs(wo - Math.round(wo));

export function nachbarn(wo, staende) {
  const von = Math.min(Math.floor(wo), staende.length - 1);
  return [staende[von], staende[Math.min(von + 1, staende.length - 1)]];
}

export function standBei(wo, staende) {
  const [von, bis] = nachbarn(wo, staende);
  return von + (bis - von) * strecke(wo - Math.floor(wo), NAH, 1 - NAH);
}

export const haltBei = (wo) => (abstand(wo) <= NAH ? Math.round(wo) : null);

export const blasenBei = (wo) => 1 - strecke(abstand(wo), GANZ_DA, NAH);
