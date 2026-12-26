export const USAGE_EVENT_KIND = Object.freeze({
  VOICE_MINUTE: "voice_minute",
  AI_TOKEN: "ai_token",
  SMS: "sms",
  NUMBER_MONTH: "number_month",
});

export const WIDERRUF_PATH = "/api/widerruf";
export const WIDERRUF_ANGABEN_PATH = `${WIDERRUF_PATH}/angaben`;
export const WIDERRUF_RUECKGAENGIG_PATH = `${WIDERRUF_PATH}/rueckgaengig`;

export const KUNDENZUSTAND = Object.freeze({
  OHNE_ABO: "ohne_abo",
  AKTIV: "aktiv",
  ZAHLUNG_OFFEN: "zahlung_offen",
  BEENDET: "beendet",
});

export const REIFE = Object.freeze({
  ERWARTET: "erwartet",
  VORLAEUFIG: "vorlaeufig",
  BELEGT: "belegt",
  STRUKTURELL_UNBESCHAFFBAR: "beleg_strukturell_unbeschaffbar",
});

export const REIFE_FORTSCHRITT = Object.freeze([REIFE.ERWARTET, REIFE.VORLAEUFIG, REIFE.BELEGT]);

export const REIFE_TERMINAL = Object.freeze([REIFE.STRUKTURELL_UNBESCHAFFBAR]);

export const REIFE_SUMMIERBAR = Object.freeze([REIFE.VORLAEUFIG, REIFE.BELEGT]);

export const CENTS_PER_EUR = 100;

export const EUR_DECIMALS = 2;

export function eurText(cents: number): string {
  return (cents / CENTS_PER_EUR).toFixed(EUR_DECIMALS);
}

export const MICRO_CENTS_PER_CENT = 1_000_000;

export const USAGE_CORRUPT_REASON = "usage_korrupt";

export function isBookableCents(cents: unknown): boolean {
  return (
    typeof cents === "number" && Number.isFinite(cents) && Number.isInteger(cents) && cents >= 0
  );
}

export const PROVIDER_RATE_SCALE = 1_000_000;

export function isCorrectionCents(cents: unknown): boolean {
  return Number.isFinite(cents) && Number.isInteger(cents);
}

export function isProviderMicroCents(wert: unknown): boolean {
  return typeof wert === "number" && Number.isSafeInteger(wert) && wert >= 0;
}

export const TOKENS_PER_M_TOK = 1_000_000;

export const MODEL_PRICE_RATE_FIELDS = Object.freeze([
  "inPerMTok",
  "cacheWritePerMTok",
  "cacheReadPerMTok",
  "outPerMTok",
] as const);

export type ModellRaten = Record<(typeof MODEL_PRICE_RATE_FIELDS)[number], number>;

export interface ModellPreis extends ModellRaten {
  langerPrompt?: ModellRaten & { ueberTokens: number };
}

export function ratenFuerPrompt(preis: ModellPreis, promptTokens: number): ModellRaten {
  const langerPrompt = Object.hasOwn(preis, "langerPrompt") ? preis.langerPrompt : undefined;
  return langerPrompt !== undefined && promptTokens > langerPrompt.ueberTokens ? langerPrompt : preis;
}

export interface SummierbareZeile {
  reife?: string | undefined;
  betragMikroCents?: number | null | undefined;
}

const BELEG_REF_MUSTER = /^[A-Za-z0-9_:=-]{1,128}$/;

export function isBelegRef(wert: unknown): boolean {
  return typeof wert === "string" && BELEG_REF_MUSTER.test(wert);
}

const SUMMIERBARE_REIFEN: readonly (string | undefined)[] = REIFE_SUMMIERBAR;

export function summierbareBelegzeilen<T extends SummierbareZeile>(zeilen: T[]): T[] {
  return zeilen.filter(
    (zeile) =>
      SUMMIERBARE_REIFEN.includes(zeile.reife) && isProviderMicroCents(zeile.betragMikroCents),
  );
}

export function costEvidenceSumMicroCents(zeilen: SummierbareZeile[]): number {
  return summierbareBelegzeilen(zeilen).reduce(
    (summe, zeile) => summe + Number(zeile.betragMikroCents),
    0,
  );
}

export function providerMicroCentsToBucketCents(providerMicroCents: number, rateMicro: number): number | null {
  const product = providerMicroCents * rateMicro;
  if (!Number.isSafeInteger(product)) return null;
  return Math.ceil(product / (MICRO_CENTS_PER_CENT * PROVIDER_RATE_SCALE));
}

export const KAUF_OHNE_KONTO_MERKMAL = "kauf_ohne_konto";

export const EMAIL_HINDERNIS = Object.freeze({ BESTAETIGT: "email_confirmed", VERGEBEN: "account_exists" } as const);
