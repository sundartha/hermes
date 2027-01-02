import type { leseVerbindung, schreibreihe, schreibvorgaenge, wache } from "../store/eingang.js";

export type Laeufer = typeof leseVerbindung;
export type Verbindung = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];

export type Schreibvorgaenge = typeof schreibvorgaenge;
export type Schreibreihe = typeof schreibreihe;
export type WacheRegister = typeof wache;
