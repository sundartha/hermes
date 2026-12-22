import { z } from "zod";
export const ELEVENLABS_HOECHSTDAUER_S = 7200;

export const MINUTEN_WACHE_TAKT_MS = 15_000;

export const MANDATE_OUT_OF_SCOPE = Object.freeze({
  TAKE_MESSAGE: "take_message",
  DECLINE: "decline",
  ACCEPT_BEST: "accept_best",
});

export const KEY_FACTS_LIMITS = Object.freeze({ maxItems: 10, maxLen: 200 });

export const MANDATE_OUT_OF_SCOPE_DEFAULT = MANDATE_OUT_OF_SCOPE.TAKE_MESSAGE;

export const MANDATE_OUT_OF_SCOPE_VALUES = Object.freeze(Object.values(MANDATE_OUT_OF_SCOPE));

export const ANRUFSTART_JOB = "anrufstart";

export const RECIPIENT_NAME_MAX_LENGTH = 80;

export const OPENING_SENTENCE_MAX_LENGTH = 200;

export const OPENING_SENTENCE_MUSTER = /^[^?[\]{}]*$/;

export function openingSentenceSchema(): z.ZodString {
  return z.string().max(OPENING_SENTENCE_MAX_LENGTH).regex(OPENING_SENTENCE_MUSTER);
}

export const ANRUFSTART_WARTEFRIST_MAX_MS = 120_000;

export const ANRUF_STEUERN_FRIST_MS = 8_000;

export const NICHT_ERREICHT_FRIST_MS = 75_000;

export const PROBE_VORAB_METHODE = "probe/voraussetzungen";

export const PROBE_MANGEL = Object.freeze({
  MANDANT_NICHT_AKTIV: "mandant_nicht_aktiv",
  AUFTRAGGEBER_FEHLT: "auftraggeber_fehlt",
  AUFTRAGGEBER_WEICHT_AB: "auftraggeber_weicht_ab",
  VORNAME_WEICHT_AB: "vorname_weicht_ab",
});

export const PROBE_AGENT_FELDER = Object.freeze([
  "agent.language",
  "agent.first_message",
  "turn.initial_wait_time",
  "turn.turn_timeout",
  "turn.turn_eagerness",
  "turn.silence_end_call_timeout",
  "conversation.max_duration_seconds",
  "tts.model_id",
  "tts.voice_id",
]);

export const PROBE_AGENT_NICHT_LESBAR = "agent_nicht_lesbar";

export const probeAgentWeichtAb = (feld: string): string => `agent_weicht_ab:${feld}`;

export const PROBE_AGENT_MAENGEL = Object.freeze([
  ...PROBE_AGENT_FELDER.map(probeAgentWeichtAb),
  PROBE_AGENT_NICHT_LESBAR,
]);

export const INBOUND_PATH = Object.freeze({
  ELEVENLABS: "elevenlabs",
  ABGEWIESEN: "abgewiesen",
});

export const ELEVENLABS_INIT_PATH = "/webhooks/elevenlabs/init";

export const INIT_TOKEN_HEADER = "x-hermes-init-token";

export const EL_BEGRUESSUNGSLAUT_PFAD = "/brand/hermes-begruessungslaut.wav";
