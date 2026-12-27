export const MAX_NOTIFICATIONS = 50;

export const WEBHOOK_ANCHOR_HISTORY = 6;

export const START_SPERRE_NAMENSRAUM = 1_212_369_235;

export const STRIPE_EREIGNIS_SPERRE_ABLAUF_MS = 30_000;

export const STRIPE_EREIGNIS_WARTE_TAKT_MS = 50;

export const STRIPE_EREIGNIS_WARTE_GRENZE_MS = 10_000;

export const STRIPE_EREIGNIS_ABFRAGE_FRIST_MS = 5_000;

export const START_ROUTINE = Object.freeze({ HEILUNG: 1, TRUNK_SWEEP: 2, KENNZAHLEN: 3 });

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
export const NUTZUNG_AUFFRISCHEN_FRIST_MS = 500;

export interface Anruf {
  id: string;
  tenantId: string;
}

export interface Leser<A = unknown> {
  aktiveAnrufe: () => Promise<A[]>;
  zaehleAusgehend: (sinceIso: string, filter: { tenantId: string; requestedBy?: string | null; to?: string | null }) => Promise<number>;
}

export interface Messung {
  stoppeSperre: () => void;
  teil: <T>(name: string, lauf: () => Promise<T>) => Promise<T>;
}

export interface Platzanfrage {
  tenantId: string;
  weg: string;
  hoechstzahlKunde: number;
}

export interface EingehendAnfrage {
  felder: object;
  tenantId: string;
  weg: string;
}

export interface AnspruchAnfrage<A = unknown, V = object> {
  felder: object;
  tenantId: string;
  platz: Platzanfrage;
  wartet: boolean;
  pruefe: (leser: Leser<A>) => Promise<V | null | undefined>;
  messung: Messung;
}

export type AnspruchErgebnis<A = Anruf, V = object> =
  | { vorab: V }
  | { abgelehnt: string }
  | { call: A; wartet: boolean };

export const SYSTEM_LESER = "hermes_system_leser";
