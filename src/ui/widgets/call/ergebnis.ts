import { feld } from "../gemeinsam/ist-objekt.ts";
import type { ErgebnisSaetze, Uebersetzen } from "./fenster.ts";
import { eintrag, FAILURE_REASON_LABELS, NOT_DONE_LABELS, STATE_LABELS } from "./konstanten.ts";
import { alsText } from "./textfeld.ts";

const DATUM: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const UHRZEIT: Intl.DateTimeFormatOptions = { timeStyle: "short" };
const DATUM_UND_UHRZEIT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

export interface Texte {
  uebersetze: Uebersetzen;
  saetze: ErgebnisSaetze;
  sprache: string | undefined;
}

interface Tagesteile {
  jahr: string;
  monat: string;
  tag: string;
  stunde?: string | undefined;
  minute?: string | undefined;
}

export function failureReasonKey(roh: unknown): string | null {
  if (roh === null || roh === undefined) return null;
  const [wort] = alsText(roh).split(":");
  return eintrag(FAILURE_REASON_LABELS, wort) ?? "Failed";
}

export function stateLabelKey(daten: unknown, status: string): string | undefined {
  const zustand = feld(daten, "result_state");
  const grund = feld(daten, "result_reason");
  const inFehlerzeile = status === "failed" && grund === "no-answer";
  const grundSchluessel = zustand === "not_done" && !inFehlerzeile ? eintrag(NOT_DONE_LABELS, grund) : undefined;
  return grundSchluessel ?? eintrag(STATE_LABELS, zustand);
}

export function isAwaitPlaceholder(daten: unknown, status: string): boolean {
  if (feld(daten, "objective_achieved") !== "unclear") return false;
  return status !== "completed" || feld(daten, "result_pending") === true;
}

function localDate({ jahr, monat, tag, stunde, minute }: Tagesteile): Date {
  return new Date(Number(jahr), Number(monat) - 1, Number(tag), Number(stunde ?? 0), Number(minute ?? 0));
}

function localDay(at: string) {
  const treffer = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(at);
  if (!treffer) return null;
  const [, jahr = "", monat = "", tag = "", stunde, minute] = treffer;
  const local = localDate({ jahr, monat, tag, stunde, minute });
  const brauchbar = Number(jahr) > 0 && !Number.isNaN(local.getTime());
  const rohZeit = stunde === undefined ? null : `${stunde}:${minute ?? ""}`;
  return { datum: brauchbar ? local : null, rohTag: `${jahr}-${monat}-${tag}`, rohZeit };
}

function intlText(datum: Date | null, sprache: string | undefined, optionen: Intl.DateTimeFormatOptions): string | null {
  if (!datum) return null;
  try {
    return datum.toLocaleString(sprache, optionen);
  } catch {
    return null;
  }
}

export function nextStepTime(at: string, sprache: string | undefined): string {
  const nurTag = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at);
  if (nurTag) {
    const [, jahr = "", monat = "", tag = ""] = nurTag;
    return localDate({ jahr, monat, tag }).toLocaleDateString(sprache, DATUM);
  }
  const datum = new Date(at);
  if (Number.isNaN(datum.getTime())) return at;
  return datum.toLocaleString(sprache, DATUM_UND_UHRZEIT);
}

function fillTemplate(vorlage: string, werte: Readonly<Record<string, string>>): string {
  return vorlage
    .split(/(\{who\}|\{date\}|\{time\})/)
    .map((teil) => (/^\{(who|date|time)\}$/.test(teil) ? werte[teil.slice(1, -1)] : teil))
    .join("");
}

function terminZeit(at: string, { uebersetze, saetze, sprache }: Texte): { date: string; time: string } {
  const fehlt = uebersetze(saetze.nichtGenannt ?? "");
  const tag = localDay(at);
  if (!tag) return { date: at ? (at.split("T")[0] ?? at) : fehlt, time: fehlt };
  const date = intlText(tag.datum, sprache, DATUM) ?? tag.rohTag;
  if (tag.rohZeit === null) return { date, time: fehlt };
  return { date, time: intlText(tag.datum, sprache, UHRZEIT) ?? tag.rohZeit };
}

export function appointmentSentence(termin: unknown, texte: Texte): string {
  if (typeof termin !== "object" || termin === null) return "";
  const { uebersetze, saetze } = texte;
  if (feld(termin, "confirmed") !== true) return uebersetze(saetze.terminOffen ?? "");
  const at = feld(termin, "at");
  const person = feld(termin, "confirmed_by");
  const who = typeof person === "string" && person.length > 0 ? person : uebersetze(saetze.gegenseite ?? "");
  const zeit = terminZeit(typeof at === "string" ? at : "", texte);
  return fillTemplate(uebersetze(saetze.terminBestaetigt ?? ""), { who, ...zeit });
}

function resultReasonSentence(grund: unknown, { uebersetze, saetze }: Texte): string {
  const satz = eintrag(saetze.grund, grund);
  return satz === undefined ? "" : uebersetze(satz);
}

export function resultLine(daten: unknown, texte: Texte): string {
  const roh = feld(daten, "result_summary");
  const zusammenfassung = typeof roh === "string" ? roh : "";
  const grund = resultReasonSentence(feld(daten, "result_reason"), texte);
  return [zusammenfassung, grund, appointmentSentence(feld(daten, "appointment"), texte)].filter(Boolean).join(" ");
}
