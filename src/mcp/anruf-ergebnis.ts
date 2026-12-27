import { STIMMEN_ANZAHL_META_KEY } from "../ui/widgets/gemeinsam/woerterbuch.ts";
import {
  AUSWERTUNG,
  type AnrufErgebnis,
  ergebnisAnsicht,
  type ErgebnisAnsicht,
  mapStatus,
  failureReasonBase,
} from "../begriffe/eingang.ts";
import { maskRestrictedText } from "../sperrdaten/eingang.ts";

export { mapStatus };

interface AnrufAnsicht {
  status: string;
  queued?: boolean;
  answeredAt?: string | null;
  auswertung?: string | null;
  failureReason?: string | null;
  menuOnly?: boolean | null;
  summary?: unknown;
  direction?: string;
  stimmenAnzahl?: unknown;
  result?: Partial<AnrufErgebnis> | null;
}

export function callOutcomeView(call: AnrufAnsicht): { status: ReturnType<typeof mapStatus>; failure_reason: ReturnType<typeof failureReasonBase> } {
  return { status: mapStatus(call), failure_reason: failureReasonBase(call.failureReason) };
}

export function stimmenMeta(call: AnrufAnsicht): Record<string, unknown> {
  return Number.isInteger(call.stimmenAnzahl) ? { [STIMMEN_ANZAHL_META_KEY]: call.stimmenAnzahl } : {};
}

const ergebnisSteht = (call: AnrufAnsicht): boolean =>
  call.auswertung ? call.auswertung !== AUSWERTUNG.OFFEN : Boolean(call.result);

const ergebnisKommtNoch = (call: AnrufAnsicht): boolean => call.auswertung === AUSWERTUNG.OFFEN;

export function pickTranscript(callId: string, call: AnrufAnsicht): ErgebnisAnsicht & { call_id: string; result_summary: string | null; result_pending: boolean } {
  return {
    call_id: callId,
    result_summary: ergebnisSteht(call) && typeof call.summary === "string" && call.summary !== "" ? maskRestrictedText(call.summary) : null,
    result_pending: ergebnisKommtNoch(call),
    ...maskiertesErgebnis(ergebnisAnsicht(call)),
  };
}

export function maskedTranscript(lines: { role?: string; text: string }[]): { role: string; text: string }[] {
  return lines.map((line) => ({
    role: line.role === "agent" ? "agent" : "counterparty",
    text: maskRestrictedText(line.text),
  }));
}

export function maskiertesErgebnis({ reached, counterparty_answer: antwort, next_steps: schritte }: ErgebnisAnsicht): ErgebnisAnsicht {
  return {
    reached,
    counterparty_answer: antwort && { kind: antwort.kind, text: maskRestrictedText(antwort.text) },
    next_steps: schritte.map(({ who, what, until }) => ({ who, what: maskRestrictedText(what), until })),
  };
}
