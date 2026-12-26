import { z } from "zod";
import { lastDayOfMonth } from "../utils/eingang.ts";
import { ANRUF_AKTIV } from "./anruf-zustand.ts";

export const RESULT_LIST_MAX_ITEMS = 3;
export const RESULT_TEXT_MAX_CHARS = 200;
export const RESULT_EVIDENCE_MAX_ITEMS = 2;
export const RESULT_EVIDENCE_MAX_CHARS = 160;
const RESULT_NEXT_STEPS_MAX_ITEMS = 8;
const SCHRITT_WER = ["assistant", "customer", "counterparty"] as const;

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
  confirmed: boolean;
  declined: boolean;
  mailbox?: boolean;
  appointment?: TerminBeleg;
}

export interface ErgebnisKarte {
  outcome: string | null;
  commitments: string[];
  counterpartyCommitments: string[];
  openPoints: string[];
  nextSteps: NaechsterSchritt[];
  facts: string[];
  evidence?: string[];
  counterparty?: GegenseitenUrteil;
}

interface GelesenesErgebnis {
  outcome?: unknown;
  commitments?: unknown;
  counterparty_commitments?: unknown;
  open_points?: unknown;
  next_steps?: unknown;
  facts?: unknown;
  evidence?: unknown;
}

interface AnsichtKarte {
  outcome: string | null;
  commitments: string[];
  counterparty_commitments: string[];
  open_points: string[];
  next_steps: NaechsterSchritt[];
}

export function evidenceRetentionEnabled(privacy: { evidenceRetentionDays: number }): boolean {
  return privacy.evidenceRetentionDays > 0;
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

function kartenHatInhalt(card: ErgebnisKarte) {
  const listen = [
    card.commitments,
    card.counterpartyCommitments,
    card.openPoints,
    card.nextSteps,
    card.facts,
    card.evidence ?? [],
  ];
  return card.outcome !== null || card.counterparty !== undefined || listen.some((liste) => liste.length > 0);
}

function karteAus(parsed: GelesenesErgebnis | null | undefined): ErgebnisKarte {
  return {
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

export function normalizeCallResult(
  parsed: GelesenesErgebnis | null | undefined,
  { evidenceAllowed, counterparty }: { evidenceAllowed: boolean; counterparty?: GegenseitenUrteil },
): ErgebnisKarte | null {
  const card = karteAus(parsed);
  if (counterparty && (counterparty.confirmed || counterparty.declined || counterparty.mailbox || counterparty.appointment)) {
    card.counterparty = counterparty;
  }
  if (evidenceAllowed) {
    card.evidence = clampedList(parsed?.evidence, RESULT_EVIDENCE_MAX_ITEMS, RESULT_EVIDENCE_MAX_CHARS);
  }

  return kartenHatInhalt(card) ? card : null;
}

const AlterSchrittSchema = z.object({ text: z.string(), at: z.unknown() });

function schrittAusBestand(value: unknown): unknown {
  const alt = AlterSchrittSchema.safeParse(value);
  return alt.success ? { what: alt.data.text, until: alt.data.at } : value;
}

export function ergebnisAusBestand(gespeichert: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!gespeichert) return null;
  const { nextStep, nextSteps, ...uebrige } = gespeichert;
  const schritte = schrittListe(Array.isArray(nextSteps) ? nextSteps.map(schrittAusBestand) : []);
  return { ...uebrige, nextSteps: schritte.length > 0 ? schritte : schrittListe([{ who: "customer", what: nextStep }]) };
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
