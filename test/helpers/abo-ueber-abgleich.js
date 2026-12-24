import { aboAbgleichen } from "../../src/billing/eingang.ts";

const PERIODENBEGINN = 1890864000;
const PERIODENENDE = 1893456000;
const PREIS_SCHLUESSEL = Object.freeze({ starter: "stripeStarterPriceId", business: "stripeBusinessPriceId" });

export function stripeAboFuer({ config, planSlug, aboKennung, kunde, zahlungsart = null }) {
  return {
    id: aboKennung,
    object: "subscription",
    customer: kunde,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: zahlungsart,
    items: {
      object: "list",
      data: [
        {
          id: `si_${aboKennung}`,
          price: { id: config.billing[PREIS_SCHLUESSEL[planSlug]] },
          current_period_start: PERIODENBEGINN,
          current_period_end: PERIODENENDE,
        },
      ],
    },
  };
}

export async function aboUeberAbgleich({
  store,
  config,
  tenant,
  planSlug,
  aboKennung = `sub_${tenant}`,
  zahlungsart = null,
  accounts = { setStatus: async () => {} },
  provision = async () => ({ ok: true, wert: { reason: "queued" } }),
}) {
  const kunde = (await store.aboGelesen(tenant)).stripe.customerId;
  const abo = stripeAboFuer({ config, planSlug, aboKennung, kunde, zahlungsart });
  return aboAbgleichen({
    tenant,
    deps: {
      store,
      config,
      accounts,
      provision,
      billing: {
        listCustomerSubscriptions: async () => [abo],
        retrievePaymentMethodType: async () => null,
      },
      sessions: { invalidateByTenant: async () => {} },
      numberProvisioner: null,
      workos: null,
      auditStore: { record: async () => {} },
    },
  });
}
