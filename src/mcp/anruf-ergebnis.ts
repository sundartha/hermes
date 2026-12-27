import { STIMMEN_ANZAHL_META_KEY } from "../ui/widgets/gemeinsam/woerterbuch.ts";
import {
  type AnrufErgebnis,
  ergebnisAnsicht,
  type ErgebnisAnsicht,
  type NaechsterSchritt,
  mapStatus,
  failureReasonBase,
} from "../begriffe/eingang.ts";
import { MCP_TEXTS } from "../i18n/eingang.ts";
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

export function maskiereErgebnis(ergebnis: ErgebnisAnsicht): ErgebnisAnsicht {
  const { result_summary: zusammenfassung, counterparty_answer: antwort, next_steps: schritte } = ergebnis;
  return {
    result_summary: zusammenfassung && maskRestrictedText(zusammenfassung),
    result_pending: ergebnis.result_pending,
    reached: ergebnis.reached,
    counterparty_answer: antwort && { kind: antwort.kind, text: maskRestrictedText(antwort.text) },
    next_steps: schritte.map(({ who, what, until }) => ({ who, what: maskRestrictedText(what), until })),
    no_next_steps: ergebnis.no_next_steps,
  };
}

export function maskiertesErgebnis(call: AnrufAnsicht): ErgebnisAnsicht {
  return maskiereErgebnis(ergebnisAnsicht(call));
}

export function pickTranscript(callId: string, call: AnrufAnsicht): ErgebnisAnsicht & { call_id: string } {
  return { call_id: callId, ...maskiertesErgebnis(call) };
}

function schrittText({ who, what, until }: NaechsterSchritt): string {
  return `${who ? `${who}: ` : ""}${what}${until ? ` (until ${until})` : ""}`;
}

function schritteText({ next_steps: schritte, no_next_steps: keine }: ErgebnisAnsicht): string | null {
  if (keine) return MCP_TEXTS.en.noNextSteps;
  return schritte.length > 0 ? `${MCP_TEXTS.en.nextSteps}: ${schritte.map(schrittText).join("; ")}` : null;
}

export function ergebnisZeile(ergebnis: ErgebnisAnsicht): string {
  const { result_pending: pending, reached, result_summary: zusammenfassung, counterparty_answer: antwort } = ergebnis;
  const teile = [
    pending ? MCP_TEXTS.en.resultPending : null,
    reached && `${MCP_TEXTS.en.reached}: ${reached}`,
    zusammenfassung,
    antwort && `${antwort.kind}: ${antwort.text}`,
    schritteText(ergebnis),
  ];
  return teile.filter(Boolean).join(" | ").replace(/\s+/g, " ");
}

export function maskedTranscript(lines: { role?: string; text: string }[]): { role: string; text: string }[] {
  return lines.map((line) => ({
    role: line.role === "agent" ? "agent" : "counterparty",
    text: maskRestrictedText(line.text),
  }));
}
