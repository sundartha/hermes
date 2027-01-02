import type { schreibreihe, schreibvorgaenge, wache } from "../store/eingang.ts";

export type { Laeufer, Verbindung } from "../store/eingang.ts";

export type Schreibvorgaenge = typeof schreibvorgaenge;
export type Schreibreihe = typeof schreibreihe;
export type WacheRegister = typeof wache;
