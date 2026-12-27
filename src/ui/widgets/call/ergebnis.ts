import { feld } from "../gemeinsam/ist-objekt.ts";
import type { ErgebnisSaetze, Uebersetzen } from "./fenster.ts";
import { eintrag, FAILURE_REASON_LABELS } from "./konstanten.ts";
import { alsText } from "./textfeld.ts";

const DATUM: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const DATUM_UND_UHRZEIT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

export interface Texte {
  uebersetze: Uebersetzen;
  saetze: ErgebnisSaetze;
}

export function failureReasonKey(roh: unknown): string | null {
  if (roh === null || roh === undefined) return null;
  const [wort] = alsText(roh).split(":");
  return eintrag(FAILURE_REASON_LABELS, wort) ?? "Failed";
}

export function isAwaitPlaceholder(daten: unknown): boolean {
  return feld(daten, "result_pending") === true;
}

export function nextStepTime(at: string, sprache: string | undefined): string {
  const nurTag = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at);
  if (nurTag) {
    const [, jahr = "", monat = "", tag = ""] = nurTag;
    return new Date(Number(jahr), Number(monat) - 1, Number(tag)).toLocaleDateString(sprache, DATUM);
  }
  const datum = new Date(at);
  if (Number.isNaN(datum.getTime())) return at;
  return datum.toLocaleString(sprache, DATUM_UND_UHRZEIT);
}

function satzZumGrund(daten: unknown, saetze: ErgebnisSaetze): string | undefined {
  return eintrag(saetze, feld(daten, "failure_reason"));
}

export function nenntErgebnisOderGrund(daten: unknown, saetze: ErgebnisSaetze): boolean {
  return Boolean(feld(daten, "result_summary")) || satzZumGrund(daten, saetze) !== undefined;
}

export function resultLine(daten: unknown, { uebersetze, saetze }: Texte): string {
  const roh = feld(daten, "result_summary");
  const zusammenfassung = typeof roh === "string" ? roh : "";
  const satz = satzZumGrund(daten, saetze) ?? eintrag(saetze, feld(daten, "reached"));
  return [zusammenfassung, satz && uebersetze(satz)].filter(Boolean).join(" ");
}
