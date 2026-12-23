import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { startCheckoutWithStaleCustomerHeal } from "./card-setup.ts";

interface Billing {
  createCustomer: (args: { tenantRef: string }) => Promise<{ customerId: string }>;
  listOpenCheckoutSessions: (customerId: string) => Promise<{ id: string }[]>;
  expireCheckoutSession: (sessionId: string) => Promise<unknown>;
  retrieveCheckoutSessionStatus: (sessionId: string) => Promise<string>;
}

const BEZAHLT = Symbol("bezahlt");

async function machUngueltig(billing: Billing, sessionId: string): Promise<"bezahlt" | "ungueltig"> {
  try {
    await billing.expireCheckoutSession(sessionId);
    return "ungueltig";
  } catch (fehler) {
    const status = await billing.retrieveCheckoutSessionStatus(sessionId).catch(() => null);
    if (status === "complete") return "bezahlt";
    if (status === "expired") return "ungueltig";
    throw fehler;
  }
}

interface Store extends SperreStore {
  aboGelesen: (tenant: string) => Promise<{ stripe: { customerId?: string | null } }>;
  stripeKundeSetzenFallsLeer: (tenant: string, customerId: string) => Promise<string>;
  setTenantStripe: (tenant: string, patch: { customerId?: string | null; paymentMethodId?: string | null; paymentMethodType?: string | null }) => unknown;
}

export async function neueCheckoutSitzung<Session>(
  { store, billing, tenant, retryDelayMs }: { store: Store; billing: Billing; tenant: string; retryDelayMs: number },
  legeAn: (customerId: string) => Promise<Session>,
): Promise<{ bezahlt: true } | { bezahlt: false; session: Session; healed: boolean }> {
  const ergebnis = await nacheinanderJeSchluessel(store, `checkout:${tenant}`, () =>
    startCheckoutWithStaleCustomerHeal<Session | typeof BEZAHLT>({ store, billing, tenant, retryDelayMs }, async (customerId) => {
      for (const offene of await billing.listOpenCheckoutSessions(customerId)) {
        if ((await machUngueltig(billing, offene.id)) === "bezahlt") return BEZAHLT;
      }
      return legeAn(customerId);
    }),
  );
  if (ergebnis.session === BEZAHLT) return { bezahlt: true };
  return { bezahlt: false, session: ergebnis.session, healed: ergebnis.healed };
}
