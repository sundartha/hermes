import { ELEVENLABS_HOECHSTDAUER_S, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";

export type LaufenderAnruf = Pick<GespeicherterAnruf, "answeredAt" | "minutenfaktor"> & Partial<Pick<GespeicherterAnruf, "id">>;

export interface RestEingabe {
  kontingent: number | undefined;
  gebuchteMinuten: number;
  laufende: readonly LaufenderAnruf[];
  jetztMs: number;
}

interface MinutenfaktorSaetze {
  kiKosten: { mikroUsdJeMinute: number };
  erloes: { mikroUsdJeMinute: number };
}

const SEKUNDEN_JE_MINUTE = MS_PER_MINUTE / MS_PER_SECOND;
const PROZENT_GANZ = 100;
const TARIFE_MIT_MINUTEN = ["starter", "plus", "business"] as const;

function abgehobenMs(anruf: LaufenderAnruf): number | null {
  if (anruf.answeredAt == null) return null;
  const ms = typeof anruf.answeredAt === "number" ? anruf.answeredAt : Date.parse(anruf.answeredAt);
  return Number.isFinite(ms) ? ms : null;
}

function laufMs(anruf: LaufenderAnruf, jetztMs: number): number {
  const seit = abgehobenMs(anruf);
  return seit === null ? 0 : Math.max(0, jetztMs - seit);
}

function ganzesKontingent(kontingent: number | undefined): number {
  if (kontingent === undefined || !Number.isInteger(kontingent)) return 0;
  return Math.max(0, kontingent);
}

export function laufendeMinuten(laufende: readonly LaufenderAnruf[], jetztMs: number): number {
  return laufende.reduce((summe, anruf) => summe + Math.ceil(laufMs(anruf, jetztMs) / MS_PER_MINUTE) * anruf.minutenfaktor, 0);
}

export function restminuten({ kontingent, gebuchteMinuten, laufende, jetztMs }: RestEingabe): number {
  return Math.max(0, ganzesKontingent(kontingent) - gebuchteMinuten - laufendeMinuten(laufende, jetztMs));
}

export function restanteil({ includedMinutes, remainingMinutes }: { includedMinutes: number; remainingMinutes: number }): number {
  if (remainingMinutes <= 0) return 0;
  const verbraucht = Math.round(((includedMinutes - remainingMinutes) / includedMinutes) * PROZENT_GANZ);
  return Math.max(1, PROZENT_GANZ - verbraucht);
}

export function restsekunden({ kontingent, gebuchteMinuten, laufende, jetztMs }: RestEingabe): number {
  const laufendeSekunden = laufende.reduce((summe, anruf) => summe + Math.floor(laufMs(anruf, jetztMs) / MS_PER_SECOND) * anruf.minutenfaktor, 0);
  return Math.max(0, (ganzesKontingent(kontingent) - gebuchteMinuten) * SEKUNDEN_JE_MINUTE - laufendeSekunden);
}

export function gespraechsgrenzeS({ betreiber, restminuten: rest, minutenfaktor: faktor }: { betreiber: boolean; restminuten: number; minutenfaktor: number }): number {
  if (betreiber) return ELEVENLABS_HOECHSTDAUER_S;
  return Math.min(Math.floor(rest / faktor) * SEKUNDEN_JE_MINUTE, ELEVENLABS_HOECHSTDAUER_S);
}

export function hoechstminuten({ gespeichertS, ...grenze }: { gespeichertS: number | null | undefined } & Parameters<typeof gespraechsgrenzeS>[0]): number {
  return Math.floor((gespeichertS ?? gespraechsgrenzeS(grenze)) / SEKUNDEN_JE_MINUTE);
}

export function minutenfaktor(preisMikroUsd: number, saetze: MinutenfaktorSaetze): number {
  return Math.ceil((saetze.kiKosten.mikroUsdJeMinute + preisMikroUsd) / saetze.erloes.mikroUsdJeMinute);
}

export function kontingentFuerTarif(
  tarife: MinutenJeTarif,
  planSlug: string | null | undefined,
  preisKennung?: string | null,
): number | undefined {
  const tarif = TARIFE_MIT_MINUTEN.find((name) => name === planSlug);
  if (tarif === undefined) return undefined;
  const { minuten, preise } = tarife[tarif];
  return minuten[preise.findIndex((preis) => preis === preisKennung)] ?? minuten.at(-1);
}

export function mitZusatzminuten(kontingent: number | undefined, zusatzminuten: number): number | undefined {
  return kontingent === undefined ? undefined : kontingent + zusatzminuten;
}
