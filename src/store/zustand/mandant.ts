import {
  TENANT_STATUS,
  KUNDENZUSTAND,
  isKnownPlanSlug,
  SUBSCRIPTION_PATCH_FIELDS,
  type Abofeld,
  type KundenAbo,
  type KundenStripe,
  type Standort,
} from "../../begriffe/eingang.ts";
import { findTenant, type MandantZustand } from "./grundzugriffe.ts";

export function standortAus(lies: (feld: keyof Standort) => string | null): Standort {
  return { country: lies("country"), timezone: lies("timezone") };
}

export function tenantStripe(state: MandantZustand, tenantId: string): KundenStripe {
  const tenant = findTenant(state, tenantId);
  return {
    customerId: tenant?.stripeCustomerId ?? null,
    paymentMethodId: tenant?.stripePaymentMethodId ?? null,
    paymentMethodType: tenant?.stripePaymentMethodType ?? null,
  };
}

export function assertKnownPlanSlugIfSet(planSlug: string | null | undefined): void {
  if (planSlug != null && planSlug !== "" && !isKnownPlanSlug(planSlug)) {
    throw new Error(`setTenantSubscription: unbekannter Plan-Slug '${planSlug}' (kein Katalog-Eintrag)`);
  }
}

export function tenantSubscription(state: MandantZustand, tenantId: string): KundenAbo {
  const tenant = findTenant(state, tenantId);
  const lies = <F extends Abofeld>(feld: F) => tenant?.[SUBSCRIPTION_PATCH_FIELDS[feld]] ?? null;
  return {
    subscriptionId: lies("subscriptionId"),
    planSlug: lies("planSlug"),
    preisKennung: lies("preisKennung"),
    currentPeriodEnd: lies("currentPeriodEnd"),
    currentPeriodStart: lies("currentPeriodStart"),
    cancelAtPeriodEnd: lies("cancelAtPeriodEnd") ?? false,
    zustand: lies("zustand"),
    endetAm: lies("endetAm"),
  };
}

export function bestandsKundennummern(state: MandantZustand): string[] {
  const offen = state.tenants.filter(
    ({ status, stripeAboZustand }) =>
      status === TENANT_STATUS.ACTIVE && (!stripeAboZustand || stripeAboZustand === KUNDENZUSTAND.ZAHLUNG_OFFEN),
  );
  return [...new Set(offen.flatMap(({ stripeCustomerId }) => (stripeCustomerId ? [stripeCustomerId] : [])))];
}
