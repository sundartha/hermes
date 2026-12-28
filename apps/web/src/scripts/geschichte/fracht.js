import { glatt, strecke } from "./rechnen.js";

export const frachtBei = ([kommtAb, ganzDa, gehtAb, ganzWeg], ort) => glatt(strecke(ort, kommtAb, ganzDa)) * (1 - glatt(strecke(ort, gehtAb, ganzWeg)));
