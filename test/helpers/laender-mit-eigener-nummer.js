import { kauflandFuer } from "../../src/begriffe/rufnummern.ts";

const BUCHSTABEN = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const ALLE_KUERZEL = BUCHSTABEN.flatMap((erster) => BUCHSTABEN.map((zweiter) => erster + zweiter));

export const LAENDER_MIT_EIGENER_NUMMER = Object.freeze(ALLE_KUERZEL.filter((land) => kauflandFuer(land) === land));
