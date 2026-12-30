import { z } from "zod";
import { fehler, ok, type Ergebnis } from "../utils/eingang.ts";

export const ZAHLUNG_GESCHEITERT = "payment_failed";

const ZAHLUNG = z.discriminatedUnion("status", [
  z.object({ status: z.literal("requires_action"), client_secret: z.string().min(1) }),
  z.object({ status: z.literal("requires_confirmation"), id: z.string(), payment_method: z.string() }),
  z.object({ status: z.enum(["processing", "succeeded", "requires_payment_method", "canceled"]) }),
]);
const ZAHLUNGSVERSUCH = z.object({ status: z.string(), payment: z.object({ payment_intent: ZAHLUNG }) });
const RECHNUNG = z.discriminatedUnion("status", [
  z.object({ status: z.literal("paid") }),
  z.object({ status: z.literal("void") }),
  z.object({ id: z.string(), status: z.literal("open"), payments: z.object({ data: z.array(ZAHLUNGSVERSUCH) }) }),
]);

const OHNE_GELD: ReadonlySet<string> = new Set(["requires_payment_method", "requires_confirmation", "canceled"]);

export interface UnbestaetigteZahlung {
  zahlung: string;
  zahlungsmittel: string;
}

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

type OffeneRechnung = Extract<z.infer<typeof RECHNUNG>, { status: "open" }>;

function zahlungDer({ payments: { data } }: OffeneRechnung): z.infer<typeof ZAHLUNG> | undefined {
  const versuch = data.find(({ status }) => status !== "canceled");
  return versuch?.payment.payment_intent;
}

export function befundAus(antwortVonStripe: unknown): RechnungsBefund {
  const rechnung = RECHNUNG.parse(antwortVonStripe);
  if (rechnung.status === "paid") return { art: "bezahlt" };
  if (rechnung.status === "void") return { art: "storniert" };
  const zahlung = zahlungDer(rechnung);
  if (!zahlung) throw new Error(`Offene Rechnung ohne Zahlung rechnung=${rechnung.id}`);
  if (zahlung.status === "requires_action") return { art: "freigabe", clientSecret: zahlung.client_secret };
  return { art: OHNE_GELD.has(zahlung.status) ? "abgelehnt" : "laeuft" };
}

export function unbestaetigteZahlung(antwortVonStripe: unknown): UnbestaetigteZahlung | null {
  const gelesen = RECHNUNG.safeParse(antwortVonStripe);
  if (!gelesen.success || gelesen.data.status !== "open") return null;
  const zahlung = zahlungDer(gelesen.data);
  return zahlung?.status === "requires_confirmation" ? { zahlung: zahlung.id, zahlungsmittel: zahlung.payment_method } : null;
}
