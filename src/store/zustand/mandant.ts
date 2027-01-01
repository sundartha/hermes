import {
  NUMBER_TRANSITIONS,
  TENANT_STATUS,
  KYC_ORDER,
  KUNDENZUSTAND,
  isKnownPlanSlug,
  SUBSCRIPTION_PATCH_FIELDS,
  type Abofeld,
  type GespeicherterKunde,
  type KundenAbo,
  type KundenStripe,
  type KycStufe,
  type Standort,
} from "../../begriffe/eingang.ts";
import { tenantsOf } from "./grundlagen.js";

export type Mandant = Pick<GespeicherterKunde, "id" | "status"> & Partial<GespeicherterKunde>;

export interface Nummer {
  id: string;
  tenantId: string;
  e164: string | null;
  status: string;
}

export interface MandantZustand {
  tenants: Mandant[];
  numbers: Nummer[];
}

type Kennung = string | null | undefined;

const NUMBER_TRANSITION_MAP = new Map<string, readonly string[]>(Object.entries(NUMBER_TRANSITIONS));

export function canTransitionNumber(from: string, to: string): boolean {
  return (NUMBER_TRANSITION_MAP.get(from) ?? []).includes(to);
}

export function findNumber<N extends Nummer>(state: { numbers: N[] }, id: string): N | null {
  return state.numbers.find((number) => number.id === id) ?? null;
}

export function findTenant(state: MandantZustand, id: string): Mandant | null {
  return tenantsOf(state).find((tenant) => tenant.id === id) ?? null;
}

export function standortAus(lies: (feld: keyof Standort) => string | null): Standort {
  return { country: lies("country"), timezone: lies("timezone") };
}

export function applyOwnerIdentity(tenant: Mandant, firstName: unknown, lastName: unknown): void {
  const fn = typeof firstName === "string" ? firstName.trim() : "";
  const ln = typeof lastName === "string" ? lastName.trim() : "";
  const full = [fn, ln].filter(Boolean).join(" ");
  if (fn) tenant.firstName = fn;
  if (full) tenant.ownerName = full;
}

export function setKycLevel(state: MandantZustand, tenantId: string, level: KycStufe): Mandant {
  if (!KYC_ORDER.includes(level)) throw new Error(`setKycLevel: unbekannte KYC-Stufe ${level}`);
  const tenant = findTenant(state, tenantId);
  if (!tenant) throw new Error(`setKycLevel: Tenant ${tenantId} nicht gefunden`);
  tenant.kycLevel = level;
  return tenant;
}

export function kycReached(state: MandantZustand, tenantId: string, minLevel: KycStufe): boolean {
  const tenant = findTenant(state, tenantId);
  if (tenant?.kycLevel == null) return false;
  return KYC_ORDER.indexOf(tenant.kycLevel) >= KYC_ORDER.indexOf(minLevel);
}

export function tenantActiveSubscriber(state: MandantZustand, tenantId: string, minLevel: KycStufe): boolean {
  const tenant = findTenant(state, tenantId);
  if (tenant?.status !== TENANT_STATUS.ACTIVE) return false;
  if (tenant.kycLevel == null) return false;
  return KYC_ORDER.indexOf(tenant.kycLevel) >= KYC_ORDER.indexOf(minLevel);
}

export function tenantAboZustand(state: MandantZustand, tenantId: string): string | null {
  return findTenant(state, tenantId)?.stripeAboZustand ?? null;
}

export function tenantInactive(state: MandantZustand, tenantId: string): boolean {
  const tenant = findTenant(state, tenantId);
  return !!tenant && tenant.status !== TENANT_STATUS.ACTIVE;
}

export function setSuspendedAtIfAbsent(
  state: MandantZustand,
  tenantId: string,
  nowIso: string,
): { tenant: Mandant | null; changed: boolean } {
  const tenant = findTenant(state, tenantId);
  if (!tenant || tenant.suspendedAt) return { tenant, changed: false };
  tenant.suspendedAt = nowIso;
  return { tenant, changed: true };
}

export function clearSuspendedAt(state: MandantZustand, tenantId: string): { tenant: Mandant | null; changed: boolean } {
  const tenant = findTenant(state, tenantId);
  if (!tenant?.suspendedAt) return { tenant, changed: false };
  tenant.suspendedAt = null;
  return { tenant, changed: true };
}

export function tenantSuspendedAt(state: MandantZustand, tenantId: string): string | null {
  return findTenant(state, tenantId)?.suspendedAt ?? null;
}

export function setTenantStripe(
  state: MandantZustand,
  tenantId: string,
  {
    customerId,
    paymentMethodId,
    paymentMethodType,
  }: Partial<KundenStripe> = {},
): Mandant {
  const tenant = findTenant(state, tenantId);
  if (!tenant) throw new Error(`setTenantStripe: Tenant ${tenantId} nicht gefunden`);
  if (customerId !== undefined) tenant.stripeCustomerId = customerId;
  if (paymentMethodId !== undefined) tenant.stripePaymentMethodId = paymentMethodId;
  if (paymentMethodType !== undefined) tenant.stripePaymentMethodType = paymentMethodType;
  return tenant;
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

export function findTenantByCustomer(state: MandantZustand, customerId: Kennung): Mandant | null {
  if (!customerId) return null;
  return state.tenants.find((tenant) => tenant.stripeCustomerId === customerId) ?? null;
}

export function bestandsKundennummern(state: Pick<MandantZustand, "tenants">): string[] {
  const offen = state.tenants.filter(
    ({ status, stripeAboZustand }) =>
      status === TENANT_STATUS.ACTIVE && (!stripeAboZustand || stripeAboZustand === KUNDENZUSTAND.ZAHLUNG_OFFEN),
  );
  return [...new Set(offen.flatMap(({ stripeCustomerId }) => (stripeCustomerId ? [stripeCustomerId] : [])))];
}

export function tenantMayRequestNumber(state: MandantZustand, tenantId: string): boolean {
  const tenant = findTenant(state, tenantId);
  if (!tenant) return false;
  if (tenant.status === TENANT_STATUS.ACTIVE) return true;
  if (tenant.status === TENANT_STATUS.CLOSED) return false;
  if (tenant.suspendedAt) return false;
  return tenant.stripeAboZustand === KUNDENZUSTAND.AKTIV;
}
