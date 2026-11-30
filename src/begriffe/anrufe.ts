export const MAX_CALL_DURATION_CAP_S = 1800;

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

export const ANRUFSTART_WARTEFRIST_MAX_MS = 120_000;

export const NICHT_ERREICHT_FRIST_MS = 75_000;

export const PROBE_VORAB_METHODE = "probe/voraussetzungen";

export const PROBE_MANGEL = Object.freeze({
  MANDANT_NICHT_AKTIV: "mandant_nicht_aktiv",
  AUFTRAGGEBER_FEHLT: "auftraggeber_fehlt",
  AUFTRAGGEBER_WEICHT_AB: "auftraggeber_weicht_ab",
  VORNAME_WEICHT_AB: "vorname_weicht_ab",
});
