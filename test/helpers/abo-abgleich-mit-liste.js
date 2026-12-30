import { aboAbgleichen } from "../../src/billing/eingang.ts";
import { KONTINGENT_JE_TARIF } from "./freie-minuten.js";

export const PREIS_JE_TARIF = Object.freeze({ starter: "price_test_starter", business: "price_test_business" });

export const BETRAG_JE_TARIF = Object.freeze({ starter: 499, business: 1999 });

export const ABGLEICH_KONFIG = Object.freeze({
  billing: Object.freeze({
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
    minutenJeTarif: KONTINGENT_JE_TARIF,
  }),
});

export const PERIODE = Object.freeze({ beginn: 1767225600, ende: 1769904000 });

export function stripeAbo({
  id,
  status = "active",
  tarif = "starter",
  preis = PREIS_JE_TARIF[tarif],
  betrag = BETRAG_JE_TARIF[tarif],
  beginn = PERIODE.beginn,
  ende = PERIODE.ende,
  zahlungsart = null,
  kuendigungZumEnde = false,
  kuendigungAm = null,
}) {
  return {
    id,
    object: "subscription",
    status,
    cancel_at_period_end: kuendigungZumEnde,
    cancel_at: kuendigungAm,
    default_payment_method: zahlungsart,
    items: { data: [{ price: { id: preis, unit_amount: betrag, currency: "eur" }, current_period_start: beginn, current_period_end: ende }] },
  };
}

export async function kundeAnlegen(store, tenant, kunde = `cus_${tenant}`) {
  if (!(await store.aboGelesen(tenant)).stripe.customerId) await store.setTenantStripe(tenant, { customerId: kunde });
  return kunde;
}

export async function abgleichMitAbos({ tenant, store, abos, billing = {}, ...deps }) {
  await kundeAnlegen(store, tenant);
  return aboAbgleichen({
    tenant,
    deps: {
      store,
      config: ABGLEICH_KONFIG,
      accounts: { setStatus: async () => {}, accountByTenant: async () => null },
      sessions: { invalidateByTenant: async () => {} },
      provision: async () => ({ ok: true, wert: { reason: "queued" } }),
      numberProvisioner: null,
      workos: null,
      auditStore: { record: async () => {} },
      req: null,
      ...deps,
      billing: {
        listCustomerSubscriptions: async () => abos,
        retrievePaymentMethodType: async () => null,
        ...billing,
      },
    },
  });
}
