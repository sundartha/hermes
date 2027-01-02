import { ANRUF_AKTIV, type AnrufBeendetZustand } from "../begriffe/eingang.ts";
import { type Anrufbestand, type Feldaenderung, setzeEinmal, zeitpunktDer } from "./anruf-felder.ts";
import { expireOpenConsults } from "./anruf-rueckfragen.ts";
import { getCall } from "./zustand/grundzugriffe.ts";

export interface Ende {
  status: AnrufBeendetZustand;
  grund?: string | null;
  endedAt?: string;
  abgehobenUm?: string | null;
}

export function endCallRecordMitGrund(
  bestand: Anrufbestand,
  callId: string,
  { status, grund, endedAt = zeitpunktDer(bestand), abgehobenUm }: Ende,
): Feldaenderung {
  const call = getCall(bestand, callId);
  if (call?.status !== ANRUF_AKTIV) return { call, changed: false };
  Object.assign(call, { status, endedAt });
  expireOpenConsults(bestand, callId);
  setzeEinmal(call, "failureReason", grund);
  setzeEinmal(call, "answeredAt", abgehobenUm);
  return { call, changed: true };
}
