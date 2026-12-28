import { z } from "zod";
import { fehler, ok, type Ergebnis } from "../utils/eingang.ts";

export const ZAHLUNG_GESCHEITERT = "payment_failed";

const ZAHLUNG = z.discriminatedUnion("status", [
  z.object({ status: z.literal("requires_action"), client_secret: z.string().min(1) }),
  z.object({ status: z.enum(["processing", "succeeded", "requires_payment_method", "canceled"]) }),
]);
const ZAHLUNGSVERSUCH = z.object({ status: z.string(), payment: z.object({ payment_intent: ZAHLUNG }) });
const RECHNUNG = z.discriminatedUnion("status", [
  z.object({ status: z.literal("paid") }),
  z.object({ status: z.literal("void") }),
  z.object({ id: z.string(), status: z.literal("open"), payments: z.object({ data: z.array(ZAHLUNGSVERSUCH) }) }),
]);

export type RechnungsBefund =
  | { art: "bezahlt" | "storniert" | "laeuft" | "abgelehnt" }
  | { art: "freigabe"; clientSecret: string };

export type AuftragsErgebnis = Ergebnis<
  { status: "done" | "processing" } | { status: "requires_action"; clientSecret: string }
>;

export const zahlungUnterwegs = ({ art }: RechnungsBefund): boolean => art === "laeuft" || art === "bezahlt";

export const mussStorniertWerden = ({ art }: RechnungsBefund): boolean => art === "abgelehnt";

export const koennteNeuesMittelBelasten = ({ art }: RechnungsBefund): boolean => art === "freigabe" || art === "abgelehnt";

export function antwortZurZahlung(befund: RechnungsBefund): AuftragsErgebnis {
  if (befund.art === "freigabe")
    return ok({ status: "requires_action", clientSecret: befund.clientSecret });
  if (zahlungUnterwegs(befund)) return ok({ status: "processing" });
  return fehler(ZAHLUNG_GESCHEITERT);
}

export function befundAus(antwortVonStripe: unknown): RechnungsBefund {
  const rechnung = RECHNUNG.parse(antwortVonStripe);
  if (rechnung.status === "paid") return { art: "bezahlt" };
  if (rechnung.status === "void") return { art: "storniert" };
  const versuch = rechnung.payments.data.find(({ status }) => status !== "canceled");
  if (!versuch) throw new Error(`Offene Rechnung ohne Zahlung rechnung=${rechnung.id}`);
  const zahlung = versuch.payment.payment_intent;
  if (zahlung.status === "requires_action") return { art: "freigabe", clientSecret: zahlung.client_secret };
  const gescheitert = zahlung.status === "requires_payment_method" || zahlung.status === "canceled";
  return { art: gescheitert ? "abgelehnt" : "laeuft" };
}
