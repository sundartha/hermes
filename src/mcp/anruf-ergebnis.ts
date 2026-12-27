import { STIMMEN_ANZAHL_META_KEY } from "../ui/widgets/gemeinsam/woerterbuch.ts";
import {
  AUSWERTUNG,
  anrufAusgewertet,
  gegenseitenAnsicht,
  type GegenseitenAnsicht,
  mapStatus,
  resultCardView,
  failureReasonBase,
} from "../begriffe/eingang.ts";
import { maskRestrictedText } from "../sperrdaten/eingang.ts";

export { mapStatus };

type ErgebnisKarteAnsicht = ReturnType<typeof resultCardView>;
type Ergebnis = Parameters<typeof resultCardView>[0];

interface AnrufAnsicht {
  status: string;
  queued?: boolean;
  answeredAt?: string | null;
  auswertung?: string | null;
  failureReason?: string | null;
  menuOnly?: boolean | null;
  objectiveAchieved?: unknown;
  summary?: unknown;
  direction?: string;
  stimmenAnzahl?: unknown;
  result?: Exclude<Ergebnis, undefined>;
}

interface MaskierteKarte {
  outcome: string | null;
  commitments: string[];
  counterparty_commitments: string[];
  open_points: string[];
  next_steps: ErgebnisKarteAnsicht["next_steps"];
}

export function callOutcomeView(call: AnrufAnsicht): { status: ReturnType<typeof mapStatus>; failure_reason: ReturnType<typeof failureReasonBase> } {
  return { status: mapStatus(call), failure_reason: failureReasonBase(call.failureReason) };
}

export function stimmenMeta(call: AnrufAnsicht): Record<string, unknown> {
  return Number.isInteger(call.stimmenAnzahl) ? { [STIMMEN_ANZAHL_META_KEY]: call.stimmenAnzahl } : {};
}

function maskedOrNull(text: string | null): string | null {
  return text === null ? null : maskRestrictedText(text);
}

const ergebnisSteht = (call: AnrufAnsicht): boolean =>
  call.auswertung ? call.auswertung !== AUSWERTUNG.OFFEN : anrufAusgewertet(call);

const ergebnisKommtNoch = (call: AnrufAnsicht): boolean => call.auswertung === AUSWERTUNG.OFFEN;

export function pickTranscript(callId: string, call: AnrufAnsicht): GegenseitenAnsicht & MaskierteKarte & { call_id: string; result_summary: string | null; result_pending: boolean } {
  return {
    call_id: callId,
    result_summary: ergebnisSteht(call) && typeof call.summary === "string" && call.summary !== "" ? maskRestrictedText(call.summary) : null,
    result_pending: ergebnisKommtNoch(call),
    ...maskierteGegenseite(gegenseitenAnsicht(call)),
    ...maskedResultCard(call.result),
  };
}

export function maskedTranscript(lines: { role?: string; text: string }[]): { role: string; text: string }[] {
  return lines.map((line) => ({
    role: line.role === "agent" ? "agent" : "counterparty",
    text: maskRestrictedText(line.text),
  }));
}

export function maskierteGegenseite({ reached, counterparty_answer: antwort }: GegenseitenAnsicht): GegenseitenAnsicht {
  return { reached, counterparty_answer: antwort && { kind: antwort.kind, text: maskRestrictedText(antwort.text) } };
}

export function maskResultCardFields(card: ErgebnisKarteAnsicht): MaskierteKarte {
  return {
    outcome: maskedOrNull(card.outcome),
    commitments: card.commitments.map(maskRestrictedText),
    counterparty_commitments: card.counterparty_commitments.map(maskRestrictedText),
    open_points: card.open_points.map(maskRestrictedText),
    next_steps: card.next_steps.map(({ who, what, until }) => ({ who, what: maskRestrictedText(what), until })),
  };
}

export function maskedResultCard(result: Ergebnis): MaskierteKarte {
  return maskResultCardFields(resultCardView(result));
}
