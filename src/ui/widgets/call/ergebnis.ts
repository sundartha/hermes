import { eintrag, feld } from "../gemeinsam/ist-objekt.ts";
import type { ErgebnisSaetze, Uebersetzen } from "./fenster.ts";
import { FAILURE_REASON_LABELS } from "./konstanten.ts";
import { alsText } from "./textfeld.ts";

export { nextStepTime } from "../gemeinsam/naechste-schritte.ts";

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

function satzZumGrund(daten: unknown, saetze: ErgebnisSaetze): string | undefined {
  return eintrag(saetze, feld(daten, "failure_reason"));
}

export function nenntErgebnisOderGrund(daten: unknown, saetze: ErgebnisSaetze): boolean {
  return Boolean(feld(daten, "result_summary")) || satzZumGrund(daten, saetze) !== undefined;
}

export function resultLine(daten: unknown, { uebersetze, saetze }: Texte): string {
  const roh = feld(daten, "result_summary");
  const zusammenfassung = typeof roh === "string" ? roh : "";
  const satz = satzZumGrund(daten, saetze);
  return [zusammenfassung, satz && uebersetze(satz)].filter(Boolean).join(" ");
}
