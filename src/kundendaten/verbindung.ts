import type { schreibVerbindung } from "../store/eingang.js";

export type Laeufer = typeof schreibVerbindung;
export type Verbindung = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];
