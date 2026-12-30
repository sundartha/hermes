import { HTTP_BAD_REQUEST, HTTP_PAYMENT_REQUIRED } from "../utils/eingang.ts";
import { befundAus, unbestaetigteZahlung, type RechnungsBefund, type UnbestaetigteZahlung } from "./rechnung-ergebnis.ts";

export interface RechnungsZahler {
  retrieveInvoice: (invoiceId: string) => Promise<unknown>;
  payInvoice: (invoiceId: string, paymentMethodId: string) => Promise<unknown>;
  confirmPayment: (unbestaetigt: UnbestaetigteZahlung) => Promise<unknown>;
}

interface Zahlstelle {
  tenant: string;
  billing: RechnungsZahler;
}

async function ablehnungVermerken(tenant: string, zahle: () => Promise<unknown>): Promise<void> {
  try {
    await zahle();
  } catch (err) {
    const status: unknown = Reflect.get(Object(err), "providerStatus");
    if (status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_BAD_REQUEST) throw err;
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Zahlung abgelehnt tenant=${tenant}: ${grund}`);
  }
}

export async function zahlungAbschliessen({ tenant, billing }: Zahlstelle, rechnung: string): Promise<RechnungsBefund> {
  const gelesen = await billing.retrieveInvoice(rechnung);
  const unbestaetigt = unbestaetigteZahlung(gelesen);
  if (!unbestaetigt) return befundAus(gelesen);
  await ablehnungVermerken(tenant, () => billing.confirmPayment(unbestaetigt));
  return befundAus(await billing.retrieveInvoice(rechnung));
}

export async function rechnungBezahlen(stelle: Zahlstelle, rechnung: string, zahlungsmittel: string): Promise<RechnungsBefund> {
  await ablehnungVermerken(stelle.tenant, () => stelle.billing.payInvoice(rechnung, zahlungsmittel));
  return zahlungAbschliessen(stelle, rechnung);
}
