import { randomUUID } from "node:crypto";

import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import { ratenFuerPrompt, type ModellPreis } from "../begriffe/abrechnung.ts";
import { anrufkosten } from "../store.js";
import { KOSTEN_QUELLE, zaehleKostenFehlend } from "../utils/betriebsmessung.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { zeitplanImProzess } from "../utils/zeitplan-im-prozess.ts";

type KiAntwort = Parameters<typeof anrufkosten.kiAntwortAblegen>[0];
type KiGrund = Parameters<typeof anrufkosten.kiAntwortVormerken>[1];
type KiZweck = KiAntwort["zweck"];

const NACHHOL_TAKT_MS = MS_PER_MINUTE;
const FREMDSCHLUESSEL_FEHLER = "23503";
const GRUND = Object.freeze({ SPEICHER: "speicher", PREIS: "preis", NUTZUNG: "nutzung" } satisfies Record<string, KiGrund>);

interface Erfassung {
  tenantId: string | undefined;
  callId: string | null | undefined;
  zweck: KiZweck;
  usage: unknown;
}

const imProzess = new Map<string, { antwort: KiAntwort; geschaetzt: boolean }>();

const zahlOderNull = (wert: unknown): number | null => (typeof wert === "number" && Number.isFinite(wert) && wert >= 0 ? wert : null);

const fehlercode = (err: unknown): unknown => (err !== null && typeof err === "object" ? Reflect.get(err, "code") : undefined);

function eigenerPreis(modell: string): ModellPreis | null {
  const preise: Record<string, ModellPreis> = konfiguration().llm.modelPricesUsd;
  const preis = Object.hasOwn(preise, modell) ? preise[modell] : undefined;
  return preis ?? null;
}

export function kiKostenMikroUsd(antwort: KiAntwort): number | null {
  const preis = eigenerPreis(antwort.modell);
  if (preis === null) return null;
  const raten = ratenFuerPrompt(preis, antwort.eingabeTokens + antwort.cacheSchreibTokens + antwort.cacheLeseTokens);
  const summe =
    antwort.eingabeTokens * raten.inPerMTok +
    antwort.cacheSchreibTokens * raten.cacheWritePerMTok +
    antwort.cacheLeseTokens * raten.cacheReadPerMTok +
    antwort.ausgabeTokens * raten.outPerMTok;
  return Math.round(summe);
}

function meldeFehlschlag(grund: string, antwort: KiAntwort): void {
  const tokens = [antwort.eingabeTokens, antwort.cacheSchreibTokens, antwort.cacheLeseTokens, antwort.ausgabeTokens].join(",");
  console.warn(`[ki-kosten] grund=${grund} call=${antwort.callId} zweck=${antwort.zweck} modell=${antwort.modell} tokens=${tokens}`);
}

const feld = (objekt: object, name: string): unknown => Reflect.get(objekt, name);

function leseTokens(usage: object): { eingabe: number; cacheSchreib: number; cacheLese: number; ausgabe: number; brauchbar: boolean } {
  const werte = ["inputUncachedTokens", "inputCacheWriteTokens", "inputCacheReadTokens", "outputTokens"].map((name) => zahlOderNull(feld(usage, name)));
  const [eingabe = null, cacheSchreib = null, cacheLese = null, ausgabe = null] = werte;
  return {
    eingabe: eingabe ?? 0,
    cacheSchreib: cacheSchreib ?? 0,
    cacheLese: cacheLese ?? 0,
    ausgabe: ausgabe ?? 0,
    brauchbar: werte.every((wert) => wert !== null),
  };
}

function zuAntwort({ tenantId, callId, zweck, usage }: Erfassung): { antwort: KiAntwort; geschaetzt: boolean } | null {
  if (!tenantId || !callId || usage === null || typeof usage !== "object") return null;
  const billingModelId = feld(usage, "billingModelId");
  if (typeof billingModelId !== "string" || billingModelId === "") return null;
  const tokens = leseTokens(usage);
  return {
    antwort: {
      id: randomUUID(),
      tenantId,
      callId,
      zweck,
      modell: billingModelId,
      eingabeTokens: tokens.eingabe,
      cacheSchreibTokens: tokens.cacheSchreib,
      cacheLeseTokens: tokens.cacheLese,
      ausgabeTokens: tokens.ausgabe,
    },
    geschaetzt: feld(usage, "estimated") === true || !tokens.brauchbar,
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
    if (fehlercode(err) === FREMDSCHLUESSEL_FEHLER) return "verworfen";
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
    if (fehlercode(err) === FREMDSCHLUESSEL_FEHLER) return "verworfen";
    console.warn(`[ki-kosten] vormerken fehlgeschlagen: ${fehlerText(err)}`);
    return "offen";
  }
}

export async function kiAntwortErfassen(erfassung: Erfassung): Promise<void> {
  try {
    const gefunden = zuAntwort(erfassung);
    if (gefunden === null) return;
    const ausgang = await ablegenOderVormerken(gefunden.antwort, gefunden.geschaetzt);
    if (ausgang !== "abgelegt" && ausgang !== "verworfen") zaehleKostenFehlend(KOSTEN_QUELLE.ki);
    if (ausgang === "offen") imProzess.set(gefunden.antwort.id, { antwort: gefunden.antwort, geschaetzt: gefunden.geschaetzt });
  } catch (err) {
    console.warn(`[ki-kosten] erfassen fehlgeschlagen: ${fehlerText(err)}`);
  }
}

export async function kiImProzessNachholen(): Promise<void> {
  for (const [id, { antwort, geschaetzt }] of [...imProzess]) {
    const ausgang = await ablegenOderVormerken(antwort, geschaetzt);
    if (ausgang === "offen") zaehleKostenFehlend(KOSTEN_QUELLE.ki);
    else imProzess.delete(id);
  }
}

export function starteKiNachholen(): Promise<void> {
  return zeitplanImProzess.plane("ki-kosten-nachholen", NACHHOL_TAKT_MS, {
    lauf: kiImProzessNachholen,
    beiFehler: (err) => {
      console.error("[ki-kosten]", fehlerText(err));
    },
  });
}
