export const ANRUF_AKTIV = "active";

export const ANRUF_ZUSTAENDE = [ANRUF_AKTIV, "completed", "failed", "cancelled"] as const;

export type AnrufZustand = (typeof ANRUF_ZUSTAENDE)[number];

export function anrufZustandVon(wert: unknown): AnrufZustand | null {
  return ANRUF_ZUSTAENDE.find((zustand) => zustand === wert) ?? null;
}

export const ANRUF_BEENDET_ZUSTAENDE = ["completed", "failed", "cancelled"] as const;

export type AnrufBeendetZustand = (typeof ANRUF_BEENDET_ZUSTAENDE)[number];
