import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { startCheckoutWithStaleCustomerHeal } from "./card-setup.ts";

interface Billing {
  createCustomer: (args: { tenantRef: string }) => Promise<{ customerId: string }>;
  listOpenCheckoutSessions: (customerId: string) => Promise<{ id: string }[]>;
  expireCheckoutSession: (sessionId: string) => Promise<unknown>;
}

interface Store extends SperreStore {
  aboGelesen: (tenant: string) => Promise<{ stripe: { customerId?: string | null } }>;
  stripeKundeSetzenFallsLeer: (tenant: string, customerId: string) => Promise<string>;
  setTenantStripe: (tenant: string, patch: { customerId?: string | null; paymentMethodId?: string | null; paymentMethodType?: string | null }) => unknown;
}

export function neueCheckoutSitzung<Session>(
  { store, billing, tenant, retryDelayMs }: { store: Store; billing: Billing; tenant: string; retryDelayMs: number },
  legeAn: (customerId: string) => Promise<Session>,
): Promise<{ session: Session; healed: boolean }> {
  return nacheinanderJeSchluessel(store, `checkout:${tenant}`, () =>
    startCheckoutWithStaleCustomerHeal({ store, billing, tenant, retryDelayMs }, async (customerId) => {
      for (const offene of await billing.listOpenCheckoutSessions(customerId)) {
        await billing.expireCheckoutSession(offene.id);
      }
      return legeAn(customerId);
    }),
  );
}
