import { ELEVENLABS_HOECHSTDAUER_S } from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";

export interface LaufenderAnruf {
  id?: string | undefined;
  answeredAt?: string | number | null | undefined;
  minutenfaktor: number;
}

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

function starterKontingent({ starter, starterAlterPreis }: MinutenJeTarif, preisKennung: string | null | undefined): number | undefined {
  if (!starterAlterPreis || preisKennung === starterAlterPreis.verkaufterPreis) return starter;
  return starterAlterPreis.minuten;
}

export function kontingentFuerTarif(
  tarife: MinutenJeTarif,
  planSlug: string | null | undefined,
  preisKennung?: string | null,
): number | undefined {
  if (planSlug === "starter") return starterKontingent(tarife, preisKennung);
  if (planSlug === "plus") return tarife.plus;
  if (planSlug === "business") return tarife.business;
  return undefined;
}

export function mitZusatzminuten(kontingent: number | undefined, zusatzminuten: number): number | undefined {
  return kontingent === undefined ? undefined : kontingent + zusatzminuten;
}
