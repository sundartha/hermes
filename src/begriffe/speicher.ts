import type { GespeicherterAnruf } from "./anruf.ts";

export const MAX_NOTIFICATIONS = 50;

export const START_SPERRE_NAMENSRAUM = 1_212_369_235;

export const STRIPE_EREIGNIS_SPERRE_ABLAUF_MS = 30_000;

export const STRIPE_EREIGNIS_WARTE_TAKT_MS = 50;

export const STRIPE_EREIGNIS_WARTE_GRENZE_MS = 10_000;

export const STRIPE_EREIGNIS_ABFRAGE_FRIST_MS = 5_000;

export const START_ROUTINE = Object.freeze({ HEILUNG: 1 });

export const EINSTELLUNGEN_NACHLADEN_FRIST_MS = 1_500;

export const LEBENSZEICHEN_TAKT_MS = 10_000;

export const LEBENSZEICHEN_FRIST_S = 30;

export const LEBENSZEICHEN_LOESCHALTER_MIN = 10;

export const LEITUNGSPLATZ_DB_FRIST_MS = 5_000;

export const EINGEHEND_PLATZ_FRIST_MS = 1_000;

export const ANRUF_SPERRE_NAMENSRAUM = 2_667;

export const ANRUF_SPERRE_FRIST_MS = 5_000;

export const TTS_ABLAGE_DB_FRIST_MS = 5_000;

export const TTS_ABLAGE_TAKT_MS = 100;
export const NUTZUNG_DB_FRIST_MS = 5_000;

export interface Leser<A = unknown> {
  aktiveAnrufe: () => Promise<A[]>;
  zaehleAusgehend: (sinceIso: string, filter: { tenantId: string; requestedBy?: string | null; to?: string | null }) => Promise<number>;
}

export interface Messung {
  stoppeSperre: () => void;
  teil: <T>(name: "ms_speichern" | "ms_platz", lauf: () => Promise<T>) => Promise<T>;
}

export type Leitungsanbieter = "telnyx" | "elevenlabs";

export interface Platzanfrage {
  tenantId: string;
  weg: Leitungsanbieter;
  hoechstzahlKunde: number;
}

export interface EingehendAnfrage {
  felder: object;
  tenantId: string;
  weg: Leitungsanbieter;
}

export interface AnspruchAnfrage<A = unknown, V = object> {
  felder: object;
  tenantId: string;
  platz: Platzanfrage;
  wartet: boolean;
  pruefe: (leser: Leser<A>) => Promise<V | null | undefined>;
  messung: Messung;
}

export type AnspruchErgebnis<A = Pick<GespeicherterAnruf, "id" | "tenantId">, V = object> =
  | { vorab: V }
  | { abgelehnt: string }
  | { call: A; wartet: boolean };
