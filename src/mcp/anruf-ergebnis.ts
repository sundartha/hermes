import { STIMMEN_ANZAHL_META_KEY } from "../ui/widget-i18n.js";
import { mapStatus, resultCardView } from "../call-result.ts";
import { localeFor } from "../i18n/locales.ts";
import { maskRestrictedText } from "../restricted-data.ts";
import { failureReasonBase } from "../telephony/failure-reason.ts";
import { ergebnisZustand } from "../telephony/ergebnis-zustand.ts";

export { mapStatus };

type ErgebnisKarteAnsicht = ReturnType<typeof resultCardView>;
type Ergebnis = Parameters<typeof resultCardView>[0];

type AnrufAnsicht = Parameters<typeof ergebnisZustand>[0] & {
  status: string;
  queued?: boolean;
  summary?: unknown;
  stimmenAnzahl?: unknown;
  language?: string;
  result?: Ergebnis;
};

export interface AnrufTexte {
  callFailedSummary: (failureReason?: string | null) => string | null;
  awaitSummary?: string;
}

interface MaskierteKarte {
  outcome: string | null;
  commitments: string[];
  counterparty_commitments: string[];
  open_points: string[];
  next_step: string | null;
}

interface MaskierterSchritt { type: string; text: string; at: unknown }

export function callOutcomeView(call: AnrufAnsicht): { status: ReturnType<typeof mapStatus>; failure_reason: ReturnType<typeof failureReasonBase> } {
  return { status: mapStatus(call), failure_reason: failureReasonBase(call.failureReason) };
}

export function stimmenMeta(call: AnrufAnsicht): Record<string, unknown> {
  return Number.isInteger(call.stimmenAnzahl) ? { [STIMMEN_ANZAHL_META_KEY]: call.stimmenAnzahl } : {};
}

const AWAIT_SUMMARY_PLACEHOLDER = localeFor("de").anrufAnsicht.awaitSummary;

function ersterText(kandidaten: unknown[]): string | undefined {
  for (const kandidat of kandidaten) {
    if (typeof kandidat === "string" && kandidat !== "") return kandidat;
  }
  return undefined;
}

function maskedOrNull(text: string | null): string | null {
  return text === null ? null : maskRestrictedText(text);
}

export function pickTranscript(callId: string, call: AnrufAnsicht, texts: AnrufTexte | null = null): ReturnType<typeof ergebnisZustand> & MaskierteKarte & { call_id: string; result_summary: string; objective_achieved: unknown } {
  const failureSummary =
    texts && mapStatus(call) === "failed" ? texts.callFailedSummary(call.failureReason) : null;
  return {
    call_id: callId,
    result_summary: maskRestrictedText(ersterText([call.result || typeof call.objectiveAchieved === "boolean" ? call.summary : null, failureSummary, texts?.awaitSummary]) ?? AWAIT_SUMMARY_PLACEHOLDER),
    objective_achieved: call.objectiveAchieved ?? "unclear",
    ...ergebnisZustand(call),
    ...maskedResultCard(call.result),
  };
}

export function maskedNextSteps(result: Ergebnis): MaskierterSchritt[] {
  return (result?.nextSteps ?? []).map((step) => ({
    type: step.type,
    text: maskRestrictedText(step.text),
    at: step.at,
  }));
}

export function maskedTranscript(lines: { role?: string; text: string }[]): { role: string; text: string }[] {
  return lines.map((line) => ({
    role: line.role === "agent" ? "agent" : "counterparty",
    text: maskRestrictedText(line.text),
  }));
}

export function maskResultCardFields(card: ErgebnisKarteAnsicht): MaskierteKarte {
  return {
    outcome: maskedOrNull(card.outcome),
    commitments: card.commitments.map(maskRestrictedText),
    counterparty_commitments: card.counterparty_commitments.map(maskRestrictedText),
    open_points: card.open_points.map(maskRestrictedText),
    next_step: maskedOrNull(card.next_step),
  };
}

export function maskedResultCard(result: Ergebnis): MaskierteKarte {
  return maskResultCardFields(resultCardView(result));
}
