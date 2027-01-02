import type { KundenStripe } from "../begriffe/eingang.ts";
import { CustomerMissingError } from "./errors.ts";
import { schlafe } from "../utils/eingang.ts";

interface Store {
  aboGelesen: (tenant: string) => Promise<{ stripe: Pick<KundenStripe, "customerId"> }>;
  stripeKundeSetzenFallsLeer: (tenant: string, customerId: string | undefined) => Promise<string | null>;
  setTenantStripe: (tenant: string, patch: Partial<KundenStripe>) => unknown;
}

interface Billing {
  createCustomer: (args: { tenantRef: string }) => Promise<{ customerId: string | undefined }>;
}

const defaultSleep = (ms: number) => schlafe(ms);

export function hasCardOnFile(
  stripe: Pick<KundenStripe, "paymentMethodId"> | null | undefined,
): boolean {
  return Boolean(stripe?.paymentMethodId);
}

export async function ensureCustomer({
  store,
  billing,
  tenant,
}: {
  store: Store;
  billing: Billing;
  tenant: string;
}): Promise<string> {
  const { customerId } = (await store.aboGelesen(tenant)).stripe;
  if (customerId) return customerId;
  const angelegt = await billing.createCustomer({ tenantRef: tenant });
  const gespeichert = await store.stripeKundeSetzenFallsLeer(tenant, angelegt.customerId);
  if (!gespeichert) throw new Error("Stripe hat keine Kundennummer geliefert");
  return gespeichert;
}

export async function startCheckoutWithStaleCustomerHeal<Session>(
  {
    store,
    billing,
    tenant,
    retryDelayMs,
    sleep = defaultSleep,
  }: {
    store: Store;
    billing: Billing;
    tenant: string;
    retryDelayMs: number;
    sleep?: (ms: number) => Promise<unknown>;
  },
  startCheckout: (customerId: string) => Promise<Session>,
): Promise<{ session: Session; healed: boolean }> {
  const customerId = await ensureCustomer({ store, billing, tenant });
  try {
    return { session: await startCheckout(customerId), healed: false };
  } catch (err) {
    if (!(err instanceof CustomerMissingError)) throw err;
    await clearTenantPaymentMethod(store, tenant);
    const freshCustomerId = await ensureCustomer({ store, billing, tenant });
    if (retryDelayMs > 0) await sleep(retryDelayMs);
    return { session: await startCheckout(freshCustomerId), healed: true };
  }
}

export async function bindPaymentMethodOnTenant(
  store: Store,
  tenant: string,
  {
    customerId,
    paymentMethodId,
    paymentMethodType,
  }: Pick<KundenStripe, "paymentMethodId"> & Partial<KundenStripe>,
): Promise<void> {
  const patch: Partial<KundenStripe> = { paymentMethodId, paymentMethodType: paymentMethodType ?? null };
  if (customerId !== undefined) patch.customerId = customerId;
  await store.setTenantStripe(tenant, patch);
}

export async function clearTenantPaymentMethod(store: Store, tenant: string): Promise<void> {
  await store.setTenantStripe(tenant, {
    customerId: null,
    paymentMethodId: null,
    paymentMethodType: null,
  });
}
