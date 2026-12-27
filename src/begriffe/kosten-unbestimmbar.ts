export const KOSTEN_UNBESTIMMBAR = Object.freeze({
  ANNAHME_UNKLAR: "annahme_unklar",
  ZEITEN_UNBRAUCHBAR: "zeiten_unbrauchbar",
  KEIN_MINUTENPREIS: "kein_minutenpreis",
} as const);

export type KostenUnbestimmbar = (typeof KOSTEN_UNBESTIMMBAR)[keyof typeof KOSTEN_UNBESTIMMBAR];
