import type { KundenStripe } from "../begriffe/eingang.ts";
import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { startCheckoutWithStaleCustomerHeal } from "./card-setup.ts";

interface Billing {
  createCustomer: (args: { tenantRef: string }) => Promise<{ customerId: string | undefined }>;
  listOpenCheckoutSessions: (customerId: string) => Promise<{ id: string }[]>;
  expireCheckoutSession: (sessionId: string) => Promise<unknown>;
  retrieveCheckoutSession: (sessionId: string) => Promise<{ status: string }>;
}

const BEZAHLT = Symbol("bezahlt");

export async function machUngueltig(billing: Pick<Billing, "expireCheckoutSession" | "retrieveCheckoutSession">, sessionId: string): Promise<"bezahlt" | "ungueltig"> {
  try {
    await billing.expireCheckoutSession(sessionId);
    return "ungueltig";
  } catch (fehler) {
    const status = (await billing.retrieveCheckoutSession(sessionId).catch(() => null))?.status;
    if (status === "complete") return "bezahlt";
    if (status === "expired") return "ungueltig";
    throw fehler;
  }
}

interface Store extends SperreStore {
  aboGelesen: (tenant: string) => Promise<{ stripe: Pick<KundenStripe, "customerId"> }>;
  stripeKundeSetzenFallsLeer: (tenant: string, customerId: string | undefined) => Promise<string | null>;
  setTenantStripe: (tenant: string, patch: Partial<KundenStripe>) => unknown;
}

export async function neueCheckoutSitzung<Session>(
  { store, billing, tenant, retryDelayMs }: { store: Store; billing: Billing; tenant: string; retryDelayMs: number },
  legeAn: (customerId: string) => Promise<Session>,
): Promise<{ bezahlt: true } | { bezahlt?: undefined; session: Session; healed: boolean }> {
  const ergebnis = await nacheinanderJeSchluessel(store, `checkout:${tenant}`, () =>
    startCheckoutWithStaleCustomerHeal<Session | typeof BEZAHLT>({ store, billing, tenant, retryDelayMs }, async (customerId) => {
      for (const offene of await billing.listOpenCheckoutSessions(customerId)) {
        if ((await machUngueltig(billing, offene.id)) === "bezahlt") return BEZAHLT;
      }
      return legeAn(customerId);
    }),
  );
  if (ergebnis.session === BEZAHLT) return { bezahlt: true };
  return { session: ergebnis.session, healed: ergebnis.healed };
}
