import crypto from "crypto";
import { MS_PER_DAY, MS_PER_HOUR } from "./utils/timer.ts";
import { fehler, ok, type Ergebnis } from "./utils/ergebnis.ts";
import { jetztDatum, jetztMs } from "./utils/zeitquelle.ts";

export const MAX_NEWSLETTER_RECIPIENTS = 5;

export const NEWSLETTER_CONFIRM_MAIL_DAILY_CAP = 10;

export const NEWSLETTER_CONFIRM_TOKEN_TTL_MS = 48 * MS_PER_HOUR;

const KEIN_LEERRAUM_ODER_AT = /^[^\s@]+$/;

export function normalizeEmail(raw: string | number | null | undefined): string {
  return String(raw ?? "").trim().toLowerCase();
}

export function isValidEmailFormat(email: string): boolean {
  const at = email.indexOf("@");
  if (at < 1) return false;
  const lokal = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!KEIN_LEERRAUM_ODER_AT.test(lokal) || !KEIN_LEERRAUM_ODER_AT.test(domain)) return false;
  return domain.slice(1, -1).includes(".");
}

function randomToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashNewsletterToken(token: unknown): string {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

interface NewsletterTokens {
  confirmToken: string;
  tokenHash: string;
  tokenExpiresAt: string;
  unsubToken: string;
}

export function newNewsletterTokens(nowMs: number = jetztMs()): NewsletterTokens {
  const confirmToken = randomToken();
  return {
    confirmToken,
    tokenHash: hashNewsletterToken(confirmToken),
    tokenExpiresAt: new Date(nowMs + NEWSLETTER_CONFIRM_TOKEN_TTL_MS).toISOString(),
    unsubToken: randomToken(),
  };
}

interface RecipientStore {
  tenantNewsletterRecipients(tenantId: string): { email: string }[];
  dailyNewsletterConfirmMailCount(tenantId: string, sinceIso: string): number;
}

export function planAddNewsletterRecipient({
  store,
  tenantId,
  rawEmail,
  accountEmail,
  now = jetztDatum(),
}: {
  store: RecipientStore;
  tenantId: string;
  rawEmail: string | number | null | undefined;
  accountEmail?: string | null | undefined;
  now?: Date;
}): Ergebnis<{ email: string }> {
  const email = normalizeEmail(rawEmail);
  if (!email || !isValidEmailFormat(email)) return fehler("invalid_format");
  if (accountEmail && normalizeEmail(accountEmail) === email) return fehler("duplicate");
  const existing = store.tenantNewsletterRecipients(tenantId);
  if (existing.some((r) => r.email === email)) return fehler("duplicate");
  if (existing.length >= MAX_NEWSLETTER_RECIPIENTS) return fehler("cap_reached");
  const sinceIso = new Date(now.getTime() - MS_PER_DAY).toISOString();
  if (store.dailyNewsletterConfirmMailCount(tenantId, sinceIso) >= NEWSLETTER_CONFIRM_MAIL_DAILY_CAP)
    return fehler("daily_limit");
  return ok({ email });
}

interface Recipient {
  email: string;
  status: string;
  createdAt: string;
}

export function publicNewsletterRecipients(recipients: Recipient[]): Recipient[] {
  return recipients.map(({ email, status, createdAt }) => ({ email, status, createdAt }));
}

export function renderNewsletterPage({
  title,
  body,
  lang = "de",
}: {
  title: string;
  body: string;
  lang?: string;
}): string {
  return (
    `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<title>${title}</title>` +
    `<style>body{font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;` +
    `color:#222;line-height:1.5}</style></head>` +
    `<body><h1>${title}</h1><p>${body}</p></body></html>`
  );
}
