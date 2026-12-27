import { z } from "zod";
import { lastDayOfMonth } from "../utils/eingang.ts";
import { ANRUF_AKTIV } from "./anruf-zustand.ts";
import { AUSWERTUNG } from "./auswertung.ts";

export const RESULT_LIST_MAX_ITEMS = 3;
export const RESULT_TEXT_MAX_CHARS = 200;
const RESULT_NEXT_STEPS_MAX_ITEMS = 8;
const SCHRITT_WER = ["assistant", "customer", "counterparty"] as const;
const ERREICHT = ["person", "mailbox", "nobody"] as const;
const ANTWORT_ART = ["agreed", "declined"] as const;

export type Erreicht = (typeof ERREICHT)[number];

export interface GegenseitenAntwort {
  kind: (typeof ANTWORT_ART)[number];
  text: string;
}

export interface NaechsterSchritt {
  who: (typeof SCHRITT_WER)[number] | null;
  what: string;
  until: string | null;
}

const ZEITPUNKT_FORM =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/;

export interface TerminBeleg {
  at: string | null;
  confirmedBy: string | null;
}

export interface GegenseitenUrteil {
  reached: Erreicht | null;
  counterpartyAnswer: GegenseitenAntwort | null;
  counterparty?: { appointment: TerminBeleg };
}

export interface ErgebnisKarte extends GegenseitenUrteil {
  outcome: string | null;
  commitments: string[];
  counterpartyCommitments: string[];
  openPoints: string[];
  nextSteps: NaechsterSchritt[];
  facts: string[];
}

interface GelesenesErgebnis {
  outcome?: unknown;
  commitments?: unknown;
  counterparty_commitments?: unknown;
  open_points?: unknown;
  next_steps?: unknown;
  facts?: unknown;
}

interface AnsichtKarte {
  outcome: string | null;
  commitments: string[];
  counterparty_commitments: string[];
  open_points: string[];
  next_steps: NaechsterSchritt[];
}

function clampedText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxChars);
}

function clampedList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const cleaned: string[] = [];
  for (const entry of value) {
    const text = clampedText(entry, maxChars);
    if (text) cleaned.push(text);
    if (cleaned.length >= maxItems) break;
  }
  return cleaned;
}

export function gueltigerZeitpunkt(value: unknown): string | null {
  const text = clampedText(value, RESULT_TEXT_MAX_CHARS);
  const treffer = text ? ZEITPUNKT_FORM.exec(text) : null;
  if (!text || !treffer) return null;
  const [, jahr = "", monat = "", tag = ""] = treffer;
  const letzterTag = lastDayOfMonth(new Date(`${jahr}-${monat}-01T00:00:00Z`)).getUTCDate();
  return Number(tag) <= letzterTag ? text : null;
}

const SchrittSchema = z.object({ who: z.unknown(), what: z.unknown(), until: z.unknown() });

function schrittAus(value: unknown): NaechsterSchritt | null {
  const roh = SchrittSchema.safeParse(value);
  const what = roh.success ? clampedText(roh.data.what, RESULT_TEXT_MAX_CHARS) : null;
  if (!roh.success || !what) return null;
  const who = SCHRITT_WER.find((kandidat) => kandidat === roh.data.who) ?? null;
  return { who, what, until: gueltigerZeitpunkt(roh.data.until) };
}

function schrittListe(value: unknown): NaechsterSchritt[] {
  if (!Array.isArray(value)) return [];
  const schritte: NaechsterSchritt[] = [];
  for (const eintrag of value) {
    const schritt = schrittAus(eintrag);
    if (schritt) schritte.push(schritt);
    if (schritte.length >= RESULT_NEXT_STEPS_MAX_ITEMS) break;
  }
  return schritte;
}

export function erreichtAus(value: unknown): Erreicht | null {
  return ERREICHT.find((kandidat) => kandidat === value) ?? null;
}

const AntwortSchema = z.object({ kind: z.enum(ANTWORT_ART), text: z.unknown() });

export function gegenseitenAntwortAus(value: unknown, reached: Erreicht | null): GegenseitenAntwort | null {
  if (reached === "mailbox" || reached === "nobody") return null;
  const roh = AntwortSchema.safeParse(value);
  const text = roh.success ? clampedText(roh.data.text, RESULT_TEXT_MAX_CHARS) : null;
  return roh.success && text ? { kind: roh.data.kind, text } : null;
}

export function normalizeCallResult(
  parsed: GelesenesErgebnis | null | undefined,
  { reached = null, counterpartyAnswer = null, counterparty }: Partial<GegenseitenUrteil>,
): ErgebnisKarte {
  return {
    reached,
    counterpartyAnswer,
    ...(counterparty && { counterparty }),
    outcome: clampedText(parsed?.outcome, RESULT_TEXT_MAX_CHARS),
    commitments: clampedList(parsed?.commitments, RESULT_LIST_MAX_ITEMS, RESULT_TEXT_MAX_CHARS),
    counterpartyCommitments: clampedList(
      parsed?.counterparty_commitments,
      RESULT_LIST_MAX_ITEMS,
      RESULT_TEXT_MAX_CHARS,
    ),
    openPoints: clampedList(parsed?.open_points, RESULT_LIST_MAX_ITEMS, RESULT_TEXT_MAX_CHARS),
    nextSteps: schrittListe(parsed?.next_steps),
    facts: clampedList(parsed?.facts, RESULT_LIST_MAX_ITEMS, RESULT_TEXT_MAX_CHARS),
  };
}

const AlterSchrittSchema = z.object({ text: z.string(), at: z.unknown() });

function schrittAusBestand(value: unknown): unknown {
  const alt = AlterSchrittSchema.safeParse(value);
  return alt.success ? { what: alt.data.text, until: alt.data.at } : value;
}

function schritteAusBestand({ nextSteps, nextStep }: Record<string, unknown>): NaechsterSchritt[] {
  const schritte = schrittListe(Array.isArray(nextSteps) ? nextSteps.map(schrittAusBestand) : []);
  return schritte.length > 0 ? schritte : schrittListe([{ who: "customer", what: nextStep }]);
}

const AltesUrteilSchema = z.object({
  confirmed: z.boolean().optional(),
  declined: z.boolean().optional(),
  mailbox: z.boolean().optional(),
  appointment: z.unknown(),
});

interface Bestandszeile {
  result?: Record<string, unknown> | null;
  summary?: string | null;
  menu_only?: boolean | null;
}

function erreichtAusBestand(mailbox: boolean | undefined, menuOnly: boolean | null | undefined): Erreicht | null {
  if (mailbox) return "mailbox";
  if (typeof menuOnly !== "boolean") return null;
  return menuOnly ? "nobody" : "person";
}

function urteilAusBestand({ result, summary, menu_only: menuOnly }: Bestandszeile): Record<string, unknown> {
  const { counterparty, counterpartyCommitments, outcome } = result ?? {};
  const { confirmed, declined, mailbox, appointment } = AltesUrteilSchema.safeParse(counterparty).data ?? {};
  const reached = erreichtAusBestand(mailbox, menuOnly);
  const ergebnissatz = clampedText(outcome, RESULT_TEXT_MAX_CHARS) ?? summary;
  const zusage = clampedList(counterpartyCommitments, RESULT_LIST_MAX_ITEMS, RESULT_TEXT_MAX_CHARS).join(" ");
  const antwort = declined ? { kind: "declined", text: ergebnissatz } : confirmed ? { kind: "agreed", text: zusage || ergebnissatz } : null;
  return {
    reached,
    counterpartyAnswer: gegenseitenAntwortAus(antwort, reached),
    ...(appointment ? { counterparty: { appointment } } : {}),
  };
}

export function ergebnisAusBestand(zeile: Bestandszeile): Record<string, unknown> | null {
  if (!zeile.result) return null;
  const { nextStep, nextSteps, counterparty, ...uebrige } = zeile.result;
  if (!("reached" in uebrige)) Object.assign(uebrige, urteilAusBestand(zeile));
  else if (counterparty) Object.assign(uebrige, { counterparty });
  return { ...uebrige, nextSteps: schritteAusBestand({ nextStep, nextSteps }) };
}

export function stripResultEvidence(call: { result?: Record<string, unknown> | null }): Record<string, unknown> | null {
  if (!call.result || !("evidence" in call.result)) return null;
  return Object.fromEntries(Object.entries(call.result).filter(([schluessel]) => schluessel !== "evidence"));
}

export function resultCardView(result: Partial<ErgebnisKarte> | null | undefined): AnsichtKarte {
  const card: Partial<ErgebnisKarte> = result ?? {};
  return {
    outcome: card.outcome ?? null,
    commitments: card.commitments ?? [],
    counterparty_commitments: card.counterpartyCommitments ?? [],
    open_points: card.openPoints ?? [],
    next_steps: card.nextSteps ?? [],
  };
}

export function mapStatus(call: { status: string; answeredAt?: string | null; queued?: boolean }): string {
  if (call.status === ANRUF_AKTIV) return call.answeredAt ? "in_progress" : call.queued ? "queued" : "dialing";
  return call.status;
}

export function anrufAusgewertet(call: { result?: unknown; objectiveAchieved?: unknown }): boolean {
  return Boolean(call.result) || typeof call.objectiveAchieved === "boolean";
}

const AGENT_ROLE = "agent";

export function gegenseitenTexte(transcript: readonly { role?: string; text?: string }[]): string[] {
  const texte: string[] = [];
  for (const zeile of transcript) {
    if (zeile.role !== AGENT_ROLE && typeof zeile.text === "string" && zeile.text.trim() !== "") texte.push(zeile.text);
  }
  return texte;
}

export function nurTelefonmenue(transcript: readonly { role?: string; text?: string }[]): boolean {
  return transcript.length > 0 && gegenseitenTexte(transcript).length === 0;
}

interface AnrufMitErgebnis {
  status?: string;
  direction?: string;
  answeredAt?: unknown;
  auswertung?: string | null;
  menuOnly?: boolean | null;
  result?: Partial<ErgebnisKarte> | null;
}

export const gespraechUnvollstaendig = ({ auswertung }: { auswertung?: string | null }): boolean =>
  auswertung === AUSWERTUNG.OFFEN || auswertung === AUSWERTUNG.NICHT_MOEGLICH;

function werErreicht(call: AnrufMitErgebnis): Erreicht | null {
  if (call.result?.reached) return call.result.reached;
  if (call.menuOnly === true && !gespraechUnvollstaendig(call)) return "nobody";
  const nieAbgenommen = call.direction === "outbound" && call.status !== ANRUF_AKTIV && !call.answeredAt;
  return nieAbgenommen ? "nobody" : null;
}

export interface GegenseitenAnsicht {
  reached: Erreicht | null;
  counterparty_answer: GegenseitenAntwort | null;
}

export function gegenseitenAnsicht(call: AnrufMitErgebnis): GegenseitenAnsicht {
  const reached = werErreicht(call);
  return { reached, counterparty_answer: gegenseitenAntwortAus(call.result?.counterpartyAnswer, reached) };
}
