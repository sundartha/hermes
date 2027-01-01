import type {
  anrufFelder,
  leseVerbindung,
  macheAnrufFinden,
  neuerAnruf,
  schreibreihe,
  schreibvorgaenge,
  wache,
} from "../store/eingang.js";

export type Laeufer = typeof leseVerbindung;
export type Verbindung = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];

export type Schreibvorgaenge = typeof schreibvorgaenge;
export type Schreibreihe = typeof schreibreihe;
export type WacheRegister = typeof wache;

export type NeuerAnruf = ReturnType<typeof neuerAnruf>;
export type AnrufFinden = ReturnType<typeof macheAnrufFinden>;
export type Anrufschluessel = Parameters<AnrufFinden["nachSchluessel"]>[0];

export type Anrufbestand = Parameters<typeof anrufFelder.markBilled>[0];
export type Feldaenderung = ReturnType<typeof anrufFelder.markBilled>;
export type Bindung = ReturnType<typeof anrufFelder.bindInboundElConversation>;
export type GehalteneBindung = Parameters<typeof anrufFelder.uebernehmeGehalteneBindung>[1];
export type Feldregel<Wert> = (bestand: Anrufbestand, callId: string, wert: Wert) => Feldaenderung;
