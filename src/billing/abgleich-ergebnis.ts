import { z } from "zod";

import { KUNDENZUSTAND } from "../begriffe/eingang.ts";
import type { Ergebnis } from "../utils/eingang.ts";
import type { GescheiterterKunde } from "./offene-kunden.ts";

export const ABGLEICH_ERGEBNIS = Object.freeze({
  WEISS_NICHT: "weiss_nicht",
  ZWEI_LAUFENDE: "zwei_laufende",
});

interface Grund {
  reason?: string | undefined;
}

export type Provisionsergebnis = Ergebnis<Grund, string | Grund>;

export interface Profilergebnis {
  provisioned: boolean;
  reason: string | null;
  keys: number;
}

const AUSGANG = z.enum([
  KUNDENZUSTAND.AKTIV,
  KUNDENZUSTAND.ZAHLUNG_OFFEN,
  KUNDENZUSTAND.BEENDET,
  ABGLEICH_ERGEBNIS.WEISS_NICHT,
  ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE,
]);

export interface AbgleichErgebnis {
  ergebnis: z.infer<typeof AUSGANG> | null;
  stripeFehler: boolean;
  aktivierung: {
    activated: boolean;
    provisioned?: Provisionsergebnis | null | undefined;
    profile: Profilergebnis;
  } | null;
}

const GRUND = z.object({ reason: z.string().optional() }).passthrough();
const PROVISIONSERGEBNIS = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), wert: GRUND }).passthrough(),
  z.object({ ok: z.literal(false), fehler: z.union([z.string(), GRUND]) }).passthrough(),
]);
const PROFILERGEBNIS = z.object({ provisioned: z.boolean(), reason: z.string().nullable(), keys: z.number() }).passthrough();
const AKTIVIERUNG = z
  .object({ activated: z.boolean(), provisioned: PROVISIONSERGEBNIS.nullish(), profile: PROFILERGEBNIS })
  .passthrough();

export const GESPEICHERTES_ABGLEICH_ERGEBNIS: z.ZodType<AbgleichErgebnis, z.ZodTypeDef, unknown> = z
  .object({ ergebnis: AUSGANG.nullable(), stripeFehler: z.boolean(), aktivierung: AKTIVIERUNG.nullable() })
  .passthrough();

export type Abgleichlage =
  | { offen: true; gemeldetAm: string }
  | { offen: false; gemeldetAm: string | null; ergebnis: AbgleichErgebnis | null };

export interface StripeAbgleichSpeicher {
  melde: (kunde: string) => Promise<string>;
  uhr: () => Promise<string>;
  ergebnisSeit: (kunde: string, zeit: string) => Promise<AbgleichErgebnis | null>;
  erledige: (kunde: string, gelesen: { gelesenAm: string; ergebnis?: AbgleichErgebnis }) => Promise<void>;
  lage: (kunde: string) => Promise<Abgleichlage | null>;
  vermerkeFehlversuch: (kunde: string, versuch: { seit: string; naechster: (versuche: number) => Date }) => Promise<void>;
  faellige: (jetzt: Date) => Promise<string[]>;
  zuAlarmieren: (abVersuchen: number) => Promise<GescheiterterKunde[]>;
  vermerkeAlarm: (kunden: string[], jetzt: Date) => Promise<void>;
  loescheErledigte: (vor: Date) => Promise<void>;
}
