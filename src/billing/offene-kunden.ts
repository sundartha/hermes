const ERSTE_PAUSE_S = 60;
const PAUSE_FAKTOR = 2;
const LAENGSTE_PAUSE_S = 900;

export const ALARM_AB_VERSUCHEN = 5;

export interface GescheiterterKunde {
  kunde: string;
  gemeldetAm: string;
}

export function naechsterVersuchInS(versuche: number): number {
  return Math.min(ERSTE_PAUSE_S * PAUSE_FAKTOR ** (versuche - 1), LAENGSTE_PAUSE_S);
}

export function sammelalarm(gescheiterte: readonly GescheiterterKunde[]): { schluessel: string; meldezeile: string } | null {
  const [beispiel] = gescheiterte;
  if (!beispiel) return null;
  return {
    schluessel: `stripe-offen:${beispiel.kunde}:${beispiel.gemeldetAm}`,
    meldezeile:
      `[stripe-offen] Stripe-Kunden nach mindestens ${String(ALARM_AB_VERSUCHEN)} Versuchen nicht abgeglichen ` +
      `anzahl=${String(gescheiterte.length)} beispiel=${beispiel.kunde}, siehe docs/RUNBOOK-STRIPE-LIVE.md`,
  };
}
