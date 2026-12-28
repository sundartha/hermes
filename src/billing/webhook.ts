import { z } from "zod";
import { hmacSignaturGueltig } from "../utils/eingang.ts";
import { enumOrNull } from "./provider-enum.ts";

const SIGNATURE_TOLERANCE_S = 300;

const TEXT = z.string();
const ZEITPUNKT = z.number().optional().catch(undefined);
const PERIODE = z.object({ current_period_start: ZEITPUNKT, current_period_end: ZEITPUNKT });
const POSTEN_DATEN = z.array(PERIODE).optional();
const POSTEN = z.object({ data: POSTEN_DATEN }).optional().catch(undefined);
const ZEITRAUM = PERIODE.extend({ items: POSTEN });
const ZAHLUNGSMETHODE_KENNUNG = z.object({ id: z.string().nullish() }).passthrough();
const ZAHLUNGSMETHODE_ART = z.record(z.string(), z.unknown());

export function verifyStripeSignature({
  rawBody,
  signatureHeader,
  secret,
  nowS,
}: {
  rawBody: Buffer | null | undefined;
  signatureHeader: string | null | undefined;
  secret: string | null | undefined;
  nowS: number;
}): boolean {
  return hmacSignaturGueltig({
    rohtext: rawBody,
    kopf: signatureHeader,
    geheimnis: secret,
    schema: "v1",
    toleranzS: SIGNATURE_TOLERANCE_S,
    jetztS: nowS,
  });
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
