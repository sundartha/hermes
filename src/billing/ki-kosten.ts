import { randomUUID } from "node:crypto";

import { config } from "../config.ts";
import { anrufkosten } from "../store.js";
import type { KiAntwort, KiGrund, KiZweck } from "../store/anrufkosten-sql.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { zeitplanImProzess } from "../utils/zeitplan-im-prozess.ts";

const NACHHOL_TAKT_MS = MS_PER_MINUTE;
const FREMDSCHLUESSEL_FEHLER = "23503";
const GRUND = Object.freeze({ SPEICHER: "speicher", PREIS: "preis", NUTZUNG: "nutzung" } satisfies Record<string, KiGrund>);

interface Preis {
  inPerMTok: number;
  cacheWritePerMTok: number;
  cacheReadPerMTok: number;
  outPerMTok: number;
}

interface Nutzung {
  inputUncachedTokens?: unknown;
  inputCacheWriteTokens?: unknown;
  inputCacheReadTokens?: unknown;
  outputTokens?: unknown;
  estimated?: unknown;
  billingModelId?: unknown;
}

interface Erfassung {
  tenantId: string | undefined;
  callId: string | null | undefined;
  zweck: KiZweck;
  usage: Nutzung | null | undefined;
}

const imProzess = new Map<string, KiAntwort>();

const istZahl = (wert: unknown): wert is number => typeof wert === "number" && Number.isFinite(wert) && wert >= 0;

function eigenerPreis(modell: string): Preis | null {
  const preise: Record<string, Preis> = config.llm.modelPricesUsd;
  return Object.hasOwn(preise, modell) ? preise[modell] : null;
}

export function kiKostenMikroUsd(antwort: KiAntwort): number | null {
  const preis = eigenerPreis(antwort.modell);
  if (preis === null) return null;
  const summe =
    antwort.eingabeTokens * preis.inPerMTok +
    antwort.cacheSchreibTokens * preis.cacheWritePerMTok +
    antwort.cacheLeseTokens * preis.cacheReadPerMTok +
    antwort.ausgabeTokens * preis.outPerMTok;
  return Math.round(summe);
}

function meldeFehlschlag(grund: string, antwort: KiAntwort): void {
  const tokens = [antwort.eingabeTokens, antwort.cacheSchreibTokens, antwort.cacheLeseTokens, antwort.ausgabeTokens].join(",");
  console.warn(`[ki-kosten] grund=${grund} call=${antwort.callId} zweck=${antwort.zweck} modell=${antwort.modell} tokens=${tokens}`);
}

function zuAntwort({ tenantId, callId, zweck, usage }: Erfassung): { antwort: KiAntwort; geschaetzt: boolean } | null {
  if (!tenantId || !callId || !usage) return null;
  const { inputUncachedTokens, inputCacheWriteTokens, inputCacheReadTokens, outputTokens, billingModelId } = usage;
  if (typeof billingModelId !== "string" || billingModelId === "") return null;
  const tokens = [inputUncachedTokens, inputCacheWriteTokens, inputCacheReadTokens, outputTokens];
  const brauchbar = tokens.every(istZahl);
  const [eingabe, cacheSchreib, cacheLese, ausgabe] = brauchbar ? (tokens as number[]) : [0, 0, 0, 0];
  return {
    antwort: {
      id: randomUUID(),
      tenantId,
      callId,
      zweck,
      modell: billingModelId,
      eingabeTokens: eingabe,
      cacheSchreibTokens: cacheSchreib,
      cacheLeseTokens: cacheLese,
      ausgabeTokens: ausgabe,
    },
    geschaetzt: usage.estimated === true || !brauchbar,
  };
}

async function ablegenOderVormerken(antwort: KiAntwort, geschaetzt: boolean): Promise<"abgelegt" | "vermerkt" | "offen" | "verworfen"> {
  if (geschaetzt) return vormerken(antwort, GRUND.NUTZUNG);
  const kosten = kiKostenMikroUsd(antwort);
  if (kosten === null) return vormerken(antwort, GRUND.PREIS);
  try {
    await anrufkosten.kiAntwortAblegen(antwort, kosten);
    return "abgelegt";
  } catch (err) {
    meldeFehlschlag(GRUND.SPEICHER, antwort);
    if (Reflect.get(err as object, "code") === FREMDSCHLUESSEL_FEHLER) return "verworfen";
    console.warn(`[ki-kosten] ablegen fehlgeschlagen: ${fehlerText(err)}`);
    return vormerken(antwort, GRUND.SPEICHER, true);
  }
}

async function vormerken(antwort: KiAntwort, grund: KiGrund, schonGemeldet = false): Promise<"vermerkt" | "offen" | "verworfen"> {
  if (!schonGemeldet) meldeFehlschlag(grund, antwort);
  try {
    await anrufkosten.kiAntwortVormerken(antwort, grund);
    return "vermerkt";
  } catch (err) {
    if (Reflect.get(err as object, "code") === FREMDSCHLUESSEL_FEHLER) return "verworfen";
    console.warn(`[ki-kosten] vormerken fehlgeschlagen: ${fehlerText(err)}`);
    return "offen";
  }
}

export async function kiAntwortErfassen(erfassung: Erfassung): Promise<void> {
  try {
    const gefunden = zuAntwort(erfassung);
    if (gefunden === null) return;
    const ausgang = await ablegenOderVormerken(gefunden.antwort, gefunden.geschaetzt);
    if (ausgang === "offen") imProzess.set(gefunden.antwort.id, gefunden.antwort);
  } catch (err) {
    console.warn(`[ki-kosten] erfassen fehlgeschlagen: ${fehlerText(err)}`);
  }
}

export async function kiImProzessNachholen(): Promise<void> {
  for (const [id, antwort] of [...imProzess]) {
    const ausgang = await ablegenOderVormerken(antwort, false);
    if (ausgang !== "offen") imProzess.delete(id);
  }
}

export function starteKiNachholen(): Promise<void> {
  return zeitplanImProzess.plane("ki-kosten-nachholen", NACHHOL_TAKT_MS, {
    lauf: kiImProzessNachholen,
    beiFehler: (err) => console.error("[ki-kosten]", fehlerText(err)),
  });
}
