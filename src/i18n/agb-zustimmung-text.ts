const SATZ = Object.freeze({
  de: "Ich stimme den AGB mit Widerrufsbelehrung zu.",
  en: "I accept the terms and withdrawal policy.",
});

export function agbZustimmungText(sprache: "de" | "en"): string {
  return SATZ[sprache];
}
