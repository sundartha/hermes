import { createHash } from "node:crypto";

const WORTLAUT = Object.freeze({
  de:
    "Ich verlange ausdrücklich den Start der Leistung vor Ende der Widerrufsfrist und weiß, dass mein Widerrufsrecht erlischt, sobald sie vollständig erbracht ist. " +
    "Ich nutze Hermes nur privat.",
  en:
    "I expressly request the start of the service before the withdrawal period ends and know that my right of withdrawal expires once it is fully provided. " +
    "I use Hermes for private purposes only.",
});

export function widerrufZustimmungText(sprache: "de" | "en"): string {
  return WORTLAUT[sprache];
}

const FASSUNG_ZEICHEN = 16;

export function widerrufZustimmung(sprache: "de" | "en"): { text: string; fassung: string } {
  const text = WORTLAUT[sprache];
  return { text, fassung: createHash("sha256").update(text).digest("hex").slice(0, FASSUNG_ZEICHEN) };
}
