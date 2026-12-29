import { HTTP_BAD_REQUEST, HTTP_PAYMENT_REQUIRED } from "../utils/eingang.ts";
import { befundAus, type RechnungsBefund } from "./rechnung-ergebnis.ts";

export interface RechnungsZahler {
  retrieveInvoice: (invoiceId: string) => Promise<unknown>;
  payInvoice: (invoiceId: string, paymentMethodId: string) => Promise<unknown>;
}

export async function rechnungBezahlen(
  { tenant, billing }: { tenant: string; billing: RechnungsZahler },
  rechnung: string,
  zahlungsmittel: string,
): Promise<RechnungsBefund> {
  try {
    await billing.payInvoice(rechnung, zahlungsmittel);
  } catch (err) {
    const status: unknown = Reflect.get(Object(err), "providerStatus");
    if (status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_BAD_REQUEST) throw err;
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Zahlung abgelehnt tenant=${tenant}: ${grund}`);
  }
  return befundAus(await billing.retrieveInvoice(rechnung));
}
