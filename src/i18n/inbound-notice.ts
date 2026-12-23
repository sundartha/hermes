import { RUECKFALL_SPRACHE } from "./sprache.ts";

export const INBOUND_NOTICES = Object.freeze({
  de: "Hinweis: Sie sprechen mit einer KI, das Gespräch wird transkribiert und zusammengefasst.",
  en: "Please note: you are speaking to an AI, and this call is transcribed and summarised.",
  fr: "Information : vous parlez à une IA, cet appel est transcrit et résumé.",
});

const AI_MARKERS = /\b(ki|ai|ia)\b|assistent|assistant/i;
const TRANSCRIPT_MARKERS = /transkri|transcri|aufgezeichnet|aufzeichnung|mitgeschnitt|enregistr|recorded|recording/i;

export function hasInboundNotice(text: unknown): boolean {
  return typeof text === "string" && AI_MARKERS.test(text) && TRANSCRIPT_MARKERS.test(text);
}

export function withInboundNotice(text: string, notice: string): string {
  return hasInboundNotice(text) ? text : `${notice} ${text}`;
}

export function mitRueckfallHinweis(text: string): string {
  return withInboundNotice(text, INBOUND_NOTICES[RUECKFALL_SPRACHE]);
}
