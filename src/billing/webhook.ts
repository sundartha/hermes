import crypto from "node:crypto";
import { z } from "zod";
import { enumOrNull } from "./provider-enum.ts";

const SIGNATURE_TOLERANCE_S = 300;

const NICHT_LEERER_TEXT = z.string().min(1);
const ZWEI_TEXTE = z.tuple([z.string(), z.string()]);
const TEXT = z.string();
const ZEITPUNKT = z.number().optional().catch(undefined);
const PERIODE = z.object({ current_period_start: ZEITPUNKT, current_period_end: ZEITPUNKT });
const POSTEN_DATEN = z.array(PERIODE).optional();
const POSTEN = z.object({ data: POSTEN_DATEN }).optional().catch(undefined);
const ZEITRAUM = PERIODE.extend({ items: POSTEN });
const ZAHLUNGSMETHODE_KENNUNG = z.object({ id: z.string().nullish() }).passthrough();
const ZAHLUNGSMETHODE_ART = z.record(z.string(), z.unknown());

function parseSignatureHeader(header: string | null | undefined): { timestamp: string; v1: string[] } | null {
  const text = NICHT_LEERER_TEXT.safeParse(header);
  if (!text.success) return null;
  let timestamp: string | null = null;
  const v1: string[] = [];
  for (const part of text.data.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (key === "t") timestamp = value;
    else if (key === "v1") v1.push(value);
  }
  if (!timestamp || v1.length === 0) return null;
  return { timestamp, v1 };
}

function safeHexEqual(links: string, rechts: string): boolean {
  if (!ZWEI_TEXTE.safeParse([links, rechts]).success || links.length !== rechts.length) return false;
  return crypto.timingSafeEqual(Buffer.from(links, "hex"), Buffer.from(rechts, "hex"));
}

export function verifyStripeSignature({
  rawBody,
  signatureHeader,
  secret,
  nowS,
}: {
  rawBody: Buffer | string | null | undefined;
  signatureHeader: string | null | undefined;
  secret: string | null | undefined;
  nowS: number;
}): boolean {
  if (!secret || rawBody == null) return false;
  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return false;
  const timestampS = Number(parsed.timestamp);
  if (!Number.isFinite(timestampS)) return false;
  if (Math.abs(nowS - timestampS) > SIGNATURE_TOLERANCE_S) return false;
  const payload = `${parsed.timestamp}.${Buffer.from(rawBody).toString("utf8")}`;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return parsed.v1.some((candidate) => safeHexEqual(candidate, expected));
}

export function paymentMethodIdOf(defaultPaymentMethod: unknown): string | null {
  const text = TEXT.safeParse(defaultPaymentMethod);
  if (text.success) return text.data;
  const objekt = ZAHLUNGSMETHODE_KENNUNG.safeParse(defaultPaymentMethod);
  return objekt.success ? (objekt.data.id ?? null) : null;
}

export function paymentMethodTypeOf(defaultPaymentMethod: unknown): string | null {
  const objekt = ZAHLUNGSMETHODE_ART.safeParse(defaultPaymentMethod);
  if (!objekt.success) return null;
  return enumOrNull(objekt.data["type"]);
}

export function periodFieldsOf(subLike: unknown): {
  currentPeriodStart: number | undefined;
  currentPeriodEnd: number | undefined;
} {
  const sub = ZEITRAUM.safeParse(subLike).data;
  const items = sub?.items?.data;
  const item = items?.[0];
  return {
    currentPeriodStart: item?.current_period_start ?? sub?.current_period_start,
    currentPeriodEnd: item?.current_period_end ?? sub?.current_period_end,
  };
}
