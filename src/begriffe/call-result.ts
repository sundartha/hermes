import { z } from "zod";
import { lastDayOfMonth } from "../utils/eingang.ts";
import { ANRUF_AKTIV } from "./anruf-zustand.ts";
import type { GespeicherterAnruf, Transkriptzeile } from "./anruf.ts";
import { AUSWERTUNG } from "./auswertung.ts";

const RESULT_TEXT_MAX_CHARS = 200;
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

export interface GegenseitenUrteil {
  reached: Erreicht | null;
  counterpartyAnswer: GegenseitenAntwort | null;
}

export interface AnrufErgebnis extends GegenseitenUrteil {
  nextSteps: NaechsterSchritt[] | null;
}

function clampedText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxChars).toWellFormed();
}

function gueltigerZeitpunkt(value: unknown): string | null {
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

function schrittListe(value: unknown): NaechsterSchritt[] | null {
  if (!Array.isArray(value)) return null;
  const schritte: NaechsterSchritt[] = [];
  for (const eintrag of value) {
    const schritt = schrittAus(eintrag);
    if (schritt) schritte.push(schritt);
    if (schritte.length >= RESULT_NEXT_STEPS_MAX_ITEMS) break;
  }
  return value.length > 0 && schritte.length === 0 ? null : schritte;
}

export function erreichtAus(value: unknown): Erreicht | null {
  return ERREICHT.find((kandidat) => kandidat === value) ?? null;
}

const AntwortSchema = z.object({ kind: z.enum(ANTWORT_ART), text: z.unknown() });

const niemandGesprochen = (reached: Erreicht | null): boolean => reached === "mailbox" || reached === "nobody";

export function gegenseitenAntwortAus(value: unknown, reached: Erreicht | null): GegenseitenAntwort | null {
  if (niemandGesprochen(reached)) return null;
  const roh = AntwortSchema.safeParse(value);
  const text = roh.success ? clampedText(roh.data.text, RESULT_TEXT_MAX_CHARS) : null;
  return roh.success && text ? { kind: roh.data.kind, text } : null;
}

export function normalizeCallResult(
  parsed: { next_steps?: unknown } | null | undefined,
  { reached = null, counterpartyAnswer = null }: Partial<GegenseitenUrteil>,
): AnrufErgebnis {
  return { reached, counterpartyAnswer, nextSteps: schrittListe(parsed?.next_steps) };
}

const AlterSchrittSchema = z.object({ text: z.string(), at: z.unknown() });

function schrittAusBestand(value: unknown): unknown {
  const alt = AlterSchrittSchema.safeParse(value);
  return alt.success ? { what: alt.data.text, until: alt.data.at } : value;
}

function schritteAusBestand({ nextSteps, nextStep }: Record<string, unknown>): NaechsterSchritt[] | null {
  const schritte = schrittListe(Array.isArray(nextSteps) ? nextSteps.map(schrittAusBestand) : null);
  return schritte?.length ? schritte : (schrittListe([{ who: "customer", what: nextStep }]) ?? schritte);
}

const AltesUrteilSchema = z.object({
  confirmed: z.boolean().optional(),
  declined: z.boolean().optional(),
  mailbox: z.boolean().optional(),
});

interface Bestandszeile {
  result?: Record<string, unknown> | null;
  summary?: string | null;
  menu_only?: boolean | null;
  objective_achieved?: string | null;
}

function erreichtAusBestand(mailbox: boolean | undefined, menuOnly: boolean | null | undefined): Erreicht | null {
  if (mailbox) return "mailbox";
  if (typeof menuOnly !== "boolean") return null;
  return menuOnly ? "nobody" : "person";
}

function zusagenAusBestand(value: unknown): string {
  return Array.isArray(value) ? value.filter((zusage) => typeof zusage === "string").join(" ").trim() : "";
}

function urteilAusBestand({ result, summary, menu_only: menuOnly }: Bestandszeile): GegenseitenUrteil {
  const { counterparty, counterpartyCommitments, outcome } = result ?? {};
  const { confirmed, declined, mailbox } = AltesUrteilSchema.safeParse(counterparty).data ?? {};
  const reached = erreichtAusBestand(mailbox, menuOnly);
  const ergebnissatz = clampedText(outcome, RESULT_TEXT_MAX_CHARS) ?? summary;
  const zusage = zusagenAusBestand(counterpartyCommitments);
  const antwort = declined ? { kind: "declined", text: ergebnissatz } : confirmed ? { kind: "agreed", text: zusage || ergebnissatz } : null;
  return { reached, counterpartyAnswer: gegenseitenAntwortAus(antwort, reached) };
}

function gespeichertesUrteil({ reached: wert, counterpartyAnswer }: Record<string, unknown>): GegenseitenUrteil {
  const reached = erreichtAus(wert);
  return { reached, counterpartyAnswer: gegenseitenAntwortAus(counterpartyAnswer, reached) };
}

const nurZielBewertet = ({ objective_achieved: ziel }: Bestandszeile): boolean => ziel === "true" || ziel === "false";

export function ergebnisAusBestand(zeile: Bestandszeile): AnrufErgebnis | null {
  const { result } = zeile;
  if (!result) return nurZielBewertet(zeile) ? { reached: null, counterpartyAnswer: null, nextSteps: null } : null;
  const urteil = "reached" in result ? gespeichertesUrteil(result) : urteilAusBestand(zeile);
  return { ...urteil, nextSteps: schritteAusBestand(result) };
}

export function mapStatus(call: Pick<GespeicherterAnruf, "status" | "answeredAt"> & { queued?: boolean }): string {
  if (call.status === ANRUF_AKTIV) return call.answeredAt ? "in_progress" : call.queued ? "queued" : "dialing";
  return call.status;
}

const AGENT_ROLE = "agent";

export type Gespraechstext = readonly Pick<Transkriptzeile, "role" | "text">[];

export function gegenseitenTexte(transcript: Gespraechstext): string[] {
  const texte: string[] = [];
  for (const zeile of transcript) {
    if (zeile.role !== AGENT_ROLE && typeof zeile.text === "string" && zeile.text.trim() !== "") texte.push(zeile.text);
  }
  return texte;
}

export function nurTelefonmenue(transcript: Gespraechstext): boolean {
  return transcript.length > 0 && gegenseitenTexte(transcript).length === 0;
}

export type AnrufMitErgebnis = Pick<
  GespeicherterAnruf,
  "status" | "direction" | "answeredAt" | "auswertung" | "menuOnly" | "summary" | "result"
>;

export type UebersetzbarerAnruf = AnrufMitErgebnis & Pick<GespeicherterAnruf, "id" | "language">;

const gespraechUnvollstaendig = ({ auswertung }: Pick<AnrufMitErgebnis, "auswertung">): boolean =>
  auswertung === AUSWERTUNG.OFFEN || auswertung === AUSWERTUNG.NICHT_MOEGLICH;

function werErreicht(call: AnrufMitErgebnis): Erreicht | null {
  if (call.result?.reached) return call.result.reached;
  if (call.menuOnly === true && !gespraechUnvollstaendig(call)) return "nobody";
  const nieAbgenommen = call.direction === "outbound" && call.status !== ANRUF_AKTIV && !call.answeredAt;
  return nieAbgenommen ? "nobody" : null;
}

export interface ErgebnisAnsicht {
  result_summary: string | null;
  result_pending: boolean;
  reached: Erreicht | null;
  counterparty_answer: GegenseitenAntwort | null;
  next_steps: NaechsterSchritt[];
  no_next_steps: boolean;
}

function fertigeZusammenfassung({ auswertung, result, summary }: AnrufMitErgebnis): string | null {
  const steht = auswertung ? auswertung !== AUSWERTUNG.OFFEN : Boolean(result);
  return steht && typeof summary === "string" && summary !== "" ? summary : null;
}

export function ergebnisAnsicht(call: AnrufMitErgebnis): ErgebnisAnsicht {
  const reached = werErreicht(call);
  const pending = call.auswertung === AUSWERTUNG.OFFEN;
  const schritte = call.result?.nextSteps;
  return {
    result_summary: fertigeZusammenfassung(call),
    result_pending: pending,
    reached,
    counterparty_answer: niemandGesprochen(reached) ? null : (call.result?.counterpartyAnswer ?? null),
    next_steps: schritte ?? [],
    no_next_steps: !pending && schritte?.length === 0,
  };
}

export function ergebnisTexte(call: AnrufMitErgebnis): string[] {
  const ansicht = ergebnisAnsicht(call);
  if (ansicht.result_pending || call.status === ANRUF_AKTIV) return [];
  const texte = [ansicht.result_summary ?? "", ansicht.counterparty_answer?.text ?? "", ...ansicht.next_steps.map(({ what }) => what)];
  return [...new Set(texte.filter((text) => text !== ""))];
}

export const aufgabenText = ({ what, until }: Pick<NaechsterSchritt, "what" | "until">): string =>
  until ? `${what} (${until.replace("T", " ")})` : what;

export function aufgabenWieSchritte(aufgaben: readonly string[], gespeichert: AnrufMitErgebnis, uebersetzt: AnrufMitErgebnis): string[] {
  const neueSchritte = uebersetzt.result?.nextSteps ?? [];
  const neuerText = new Map(
    (gespeichert.result?.nextSteps ?? []).map((schritt, stelle) => [aufgabenText(schritt), aufgabenText(neueSchritte[stelle] ?? schritt)]),
  );
  return aufgaben.map((aufgabe) => neuerText.get(aufgabe) ?? aufgabe);
}

export function ergebnisMitTexten<T extends AnrufMitErgebnis>(call: T, uebersetzung: ReadonlyMap<string, string>): T {
  const { summary, result } = call;
  const uebersetzt = (text: string): string => uebersetzung.get(text) ?? text;
  const antwort = result?.counterpartyAnswer;
  return {
    ...call,
    summary: typeof summary === "string" ? uebersetzt(summary) : summary,
    result: result && {
      ...result,
      ...(antwort && { counterpartyAnswer: { ...antwort, text: uebersetzt(antwort.text) } }),
      ...(result.nextSteps && { nextSteps: result.nextSteps.map((schritt) => ({ ...schritt, what: uebersetzt(schritt.what) })) }),
    },
  };
}
