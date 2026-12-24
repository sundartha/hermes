export const ANRUF_AKTIV = "active";

export const ANRUF_ZUSTAENDE = [ANRUF_AKTIV, "completed", "failed", "cancelled"] as const;

export type AnrufZustand = (typeof ANRUF_ZUSTAENDE)[number];

export function anrufZustandVon(wert: unknown): AnrufZustand | null {
  return ANRUF_ZUSTAENDE.find((zustand) => zustand === wert) ?? null;
}

export const ANRUF_BEENDET_ZUSTAENDE = ["completed", "failed", "cancelled"] as const;

export type AnrufBeendetZustand = (typeof ANRUF_BEENDET_ZUSTAENDE)[number];

export interface AnrufKern {
  id: string;
  answeredAt?: string | null;
  callControlId?: string | null;
  elCallControlId?: string | null;
}

export interface AktiverAnruf extends AnrufKern {
  status: typeof ANRUF_AKTIV;
  endedAt: null;
}

export interface BeendeterAnruf extends AnrufKern {
  status: AnrufBeendetZustand;
  endedAt: string;
}

export type Anruf = AktiverAnruf | BeendeterAnruf;
