import { glatt, strecke } from "./rechnen.js";

const zwischen = (ort, [kommtAb, ganzDa, gehtAb, ganzWeg]) => glatt(strecke(ort, kommtAb, ganzDa)) * (1 - glatt(strecke(ort, gehtAb, ganzWeg)));

export function neueFracht(plan) {
  return { bei: (ort) => ({ "muenze": zwischen(ort, plan.muenze), "rolle": zwischen(ort, plan.rolle) }) };
}
