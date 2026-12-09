import crypto from "node:crypto";
import { z } from "zod";
import { activatePaidTenant, profileAuditDetail } from "./activation.ts";
import { provisionAuditDetail } from "./provision-outcome.ts";
import { bindPaymentMethodOnTenant, customerMatches } from "./card-setup.ts";
import { enumOrNull } from "./provider-enum.ts";
import { hasCardOnFile } from "../self-service.js";
import { makeKeyedChainMutex } from "../chain-mutex.js";
import { isKnownPlanSlug } from "../plans.ts";
import { moneyActionFor, graceDueAtIso, MONEY_ACTION, MONEY_EVENT } from "./money-events.ts";
import { attemptContractEndCleanup } from "./contract-end-cleanup.ts";
import { clearSubscriptionReference } from "./subscribe.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";

type ActivationArgs = Parameters<typeof activatePaidTenant>[0];
type CleanupArgs = Parameters<typeof attemptContractEndCleanup>[0];
type CardStore = Parameters<typeof customerMatches>[0];

interface PaymentMethodObject {
  id?: string | null | undefined;
  type?: unknown;
}

interface StripeObject {
  id?: string | null | undefined;
  status?: string | undefined;
  customer?: string | null | undefined;
  subscription?: string | null | undefined;
  cancel_at_period_end?: boolean | undefined;
  captured?: boolean;
  metadata?: { tenant_ref?: string | null | undefined; plan_slug?: string | null | undefined } | null | undefined;
  default_payment_method?: string | PaymentMethodObject | null | undefined;
  current_period_start?: number | undefined;
  current_period_end?: number | undefined;
}

interface StripeEvent {
  id?: string | null | undefined;
  type?: string | undefined;
  created?: unknown;
  data?: { object?: StripeObject | undefined } | undefined;
}

interface Interpreted {
  action: string;
  tenantRef: string | null;
  subscriptionId: string | null;
  planSlug?: string | null | undefined;
  currentPeriodEnd?: number | null | undefined;
  currentPeriodStart?: number | null | undefined;
  customerId?: string | null | undefined;
  paymentMethodId?: string | null | undefined;
  paymentMethodType?: string | null | undefined;
  cancelAtPeriodEnd?: boolean | undefined;
  suspendReason?: string | undefined;
  moneyAction?: string | undefined;
  moneyAlarm?: boolean | undefined;
}

interface SubscriptionPatch {
  subscriptionId?: string | null;
  planSlug?: string;
  currentPeriodEnd?: number;
  currentPeriodStart?: number;
  cancelAtPeriodEnd?: boolean;
  periodCreditRevoked?: boolean;
}

interface Alarm {
  prefix: string;
  detail: string;
}

interface Outcome {
  cancelScheduled?: boolean;
  activated?: boolean;
  suspended?: boolean;
  alarm?: Alarm | null;
  action?: string;
  tenant?: string | null;
}

interface Anchor {
  eventId: string | null;
  createdAt: number;
  action: string;
}

interface Register {
  mitSchluessel: (
    key: string,
    fn: (zustand: {
      letzter: Anchor | undefined;
      eintragen: (anker: Anchor) => Promise<unknown>;
    }) => Promise<Outcome | undefined>,
  ) => Promise<Outcome | undefined>;
}

type Store = {
    tenantExists: (tenant: string) => boolean;
    findTenantBySubscription: (subscriptionId: string | null) => { id: string } | null | undefined;
    findTenantByCustomer: (customerId: string) => { id: string } | null | undefined;
    tarifDeckeSchreiben?: ((tenant: string | null) => Promise<unknown>) | undefined;
    tenantSubscription: (tenant: string) => {
      subscriptionId?: string | null | undefined;
      cancelAtPeriodEnd?: boolean | undefined;
    };
    setTenantSubscription: (tenant: string, patch: SubscriptionPatch) => unknown;
    setSuspendedAtIfAbsent: (tenant: string) => Promise<unknown>;
    setBillingHold: (tenant: string, hold: { reason: string; dueAtIso?: string }) => Promise<unknown>;
    drainFlushes: () => Promise<unknown>;
    tenantStripe: (tenant: string) => { paymentMethodId?: string | null | undefined };
    stripeEreignisRegister?: Register | null | undefined;
  } & ActivationArgs["store"] &
  CardStore &
  CleanupArgs["store"];

interface Billing {
  retrievePaymentMethodType: (paymentMethodId: string) => Promise<string | null>;
  retrieveSubscription: (
    subscriptionId: string,
  ) => Promise<{ numberSetupFeeExempt: boolean; cancelAtPeriodEnd?: boolean | null | undefined }>;
}

type Audit = (action: string, req: unknown, detail: string) => unknown;

interface Deps {
  store: Store;
  accounts: ActivationArgs["accounts"];
  sessions: { invalidateByTenant: (tenant: string) => Promise<unknown> };
  audit: Audit;
  req: unknown;
  provision: ActivationArgs["provision"];
  billing: Billing | undefined;
  numberProvisioner: CleanupArgs["numberProvisioner"];
  workos: CleanupArgs["workos"];
  auditStore: NonNullable<CleanupArgs["auditStore"]>;
  sipRegistrar?: CleanupArgs["sipRegistrar"];
}

interface SerializedEvent {
  key: string;
  candidate: Anchor;
  event: StripeEvent;
}

const SIGNATURE_TOLERANCE_S = 300;

const NICHT_LEERER_TEXT = z.string().min(1);
const ZWEI_TEXTE = z.tuple([z.string(), z.string()]);
const TEXT = z.string();
const ZEITPUNKT = z.number().optional().catch(undefined);
const PERIODE = z.object({ current_period_start: ZEITPUNKT, current_period_end: ZEITPUNKT });
const POSTEN_DATEN = z.array(PERIODE).optional();
const POSTEN = z.object({ data: POSTEN_DATEN }).optional().catch(undefined);
const ZEITRAUM = PERIODE.extend({ items: POSTEN });
const ZAHLUNGSMETHODE_KENNUNG = z.object({ id: z.string().nullish() }).passthrough();
const ZAHLUNGSMETHODE_ART = z.record(z.string(), z.unknown());
const FUNKTION = z.instanceof(Function);

export const SUBSCRIPTION_EVENT = Object.freeze({
  CREATED: "customer.subscription.created",
  UPDATED: "customer.subscription.updated",
  DELETED: "customer.subscription.deleted",
  PAYMENT_FAILED: "invoice.payment_failed",
});

export const WEBHOOK_ACTION = Object.freeze({
  ACTIVATE: "activate",
  SUSPEND: "suspend",
  IGNORE: "ignore",
  MONEY: "money_event",
  CANCEL_SCHEDULED: "cancel_scheduled",
});

const ACTIVATION_PENDING_ALARM_SMS_PREFIX = "[Hermes] Aktivierung wartet auf Provisioning: ";
const SUBSCRIPTION_CONFLICT_ALARM_SMS_PREFIX = "[Hermes] Abweichendes Abo: ";
const MONEY_EVENT_ALARM_SMS_PREFIX = "[Hermes] Zahlungsereignis: ";

const CONFIRMED_SUBSCRIPTION_STATUS = Object.freeze(new Set<string | undefined>(["active", "trialing"]));

export const SUSPEND_REASON = Object.freeze({
  SUBSCRIPTION_DELETED: "subscription_deleted",
  PAYMENT_FAILED: "payment_failed",
});

const WEBHOOK_IGNORE_REASON = Object.freeze({
  NO_TENANT: "no_tenant",
  UNKNOWN_TENANT: "unknown_tenant",
});

function parseSignatureHeader(header: string | null | undefined): { timestamp: string; v1: string[] } | null {
  const text = NICHT_LEERER_TEXT.safeParse(header);
  if (!text.success) return null;
  let timestamp: string | null = null;
  const v1: string[] = [];
  for (const part of text.data.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (key === "t") timestamp = value;
    else if (key === "v1") v1.push(value);
  }
  if (!timestamp || v1.length === 0) return null;
  return { timestamp, v1 };
}

function safeHexEqual(links: string, rechts: string): boolean {
  if (!ZWEI_TEXTE.safeParse([links, rechts]).success || links.length !== rechts.length) return false;
  return crypto.timingSafeEqual(Buffer.from(links, "hex"), Buffer.from(rechts, "hex"));
}

export function verifyStripeSignature({
  rawBody,
  signatureHeader,
  secret,
  nowS,
}: {
  rawBody: Buffer | string | null | undefined;
  signatureHeader: string | null | undefined;
  secret: string | null | undefined;
  nowS: number;
}): boolean {
  if (!secret || rawBody == null) return false;
  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return false;
  const timestampS = Number(parsed.timestamp);
  if (!Number.isFinite(timestampS)) return false;
  if (Math.abs(nowS - timestampS) > SIGNATURE_TOLERANCE_S) return false;
  const payload = `${parsed.timestamp}.${Buffer.from(rawBody).toString("utf8")}`;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return parsed.v1.some((candidate) => safeHexEqual(candidate, expected));
}

function ignoredEvent(): Interpreted {
  return { action: WEBHOOK_ACTION.IGNORE, tenantRef: null, subscriptionId: null };
}

function interpretSubscriptionChange(object: StripeObject): Interpreted {
  if (!CONFIRMED_SUBSCRIPTION_STATUS.has(object.status)) return ignoredEvent();
  const period = periodFieldsOf(object);
  const shared = {
    tenantRef: tenantRefOf(object),
    subscriptionId: object.id ?? null,
    planSlug: planSlugOf(object),
    currentPeriodEnd: period.currentPeriodEnd ?? null,
    currentPeriodStart: period.currentPeriodStart ?? null,
    customerId: object.customer ?? null,
    paymentMethodId: paymentMethodIdOf(object.default_payment_method),
    paymentMethodType: paymentMethodTypeOf(object.default_payment_method),
  };
  if (object.cancel_at_period_end === true) {
    return { action: WEBHOOK_ACTION.CANCEL_SCHEDULED, ...shared, cancelAtPeriodEnd: true };
  }
  return {
    action: WEBHOOK_ACTION.ACTIVATE,
    ...shared,
    ...(object.cancel_at_period_end === false ? { cancelAtPeriodEnd: false } : {}),
  };
}

function interpretSubscriptionDeleted(object: StripeObject): Interpreted {
  return {
    action: WEBHOOK_ACTION.SUSPEND,
    suspendReason: SUSPEND_REASON.SUBSCRIPTION_DELETED,
    tenantRef: tenantRefOf(object),
    subscriptionId: object.id ?? null,
  };
}

function interpretPaymentFailed(object: StripeObject): Interpreted {
  return {
    action: WEBHOOK_ACTION.SUSPEND,
    suspendReason: SUSPEND_REASON.PAYMENT_FAILED,
    tenantRef: tenantRefOf(object),
    subscriptionId: object.subscription ?? null,
  };
}

function interpretMoneyEvent(type: string, object: StripeObject): Interpreted {
  const money = moneyActionFor(type, object);
  if (!money) return ignoredEvent();
  return {
    action: WEBHOOK_ACTION.MONEY,
    tenantRef: tenantRefOf(object),
    subscriptionId: moneyEventSubscriptionId(type, object),
    customerId: object.customer ?? null,
    moneyAction: money.action,
    moneyAlarm: money.alarm,
  };
}

export function interpretStripeEvent(event: StripeEvent | null | undefined): Interpreted {
  const object = event?.data?.object ?? {};
  const type = event?.type ?? "";
  switch (type) {
    case SUBSCRIPTION_EVENT.CREATED:
    case SUBSCRIPTION_EVENT.UPDATED:
      return interpretSubscriptionChange(object);
    case SUBSCRIPTION_EVENT.DELETED:
      return interpretSubscriptionDeleted(object);
    case SUBSCRIPTION_EVENT.PAYMENT_FAILED:
      return interpretPaymentFailed(object);
    default:
      return interpretMoneyEvent(type, object);
  }
}

function moneyEventSubscriptionId(type: string, object: StripeObject): string | null {
  if (type === MONEY_EVENT.SUBSCRIPTION_PAUSED) return object.id ?? null;
  if (type === MONEY_EVENT.PAYMENT_ACTION_REQUIRED) return object.subscription ?? null;
  return null;
}

export function paymentMethodIdOf(defaultPaymentMethod: unknown): string | null {
  const text = TEXT.safeParse(defaultPaymentMethod);
  if (text.success) return text.data;
  const objekt = ZAHLUNGSMETHODE_KENNUNG.safeParse(defaultPaymentMethod);
  return objekt.success ? (objekt.data.id ?? null) : null;
}

export function paymentMethodTypeOf(defaultPaymentMethod: unknown): string | null {
  const objekt = ZAHLUNGSMETHODE_ART.safeParse(defaultPaymentMethod);
  if (!objekt.success) return null;
  return enumOrNull(objekt.data["type"]);
}

export function periodFieldsOf(subLike: unknown): {
  currentPeriodStart: number | undefined;
  currentPeriodEnd: number | undefined;
} {
  const sub = ZEITRAUM.safeParse(subLike).data;
  const items = sub?.items?.data;
  const item = items?.[0];
  return {
    currentPeriodStart: item?.current_period_start ?? sub?.current_period_start,
    currentPeriodEnd: item?.current_period_end ?? sub?.current_period_end,
  };
}

function tenantRefOf(object: StripeObject): string | null {
  return object.metadata?.tenant_ref ?? null;
}

function planSlugOf(object: StripeObject): string | null {
  return object.metadata?.plan_slug ?? null;
}

function clearEndedSubscriptionRefAndAudit({
  store,
  tenant,
  suspendReason,
  audit,
  req,
}: {
  store: Store;
  tenant: string;
  suspendReason: string | undefined;
  audit: Audit;
  req: unknown;
}): void {
  const subscriptionEnded = suspendReason === SUSPEND_REASON.SUBSCRIPTION_DELETED;
  if (subscriptionEnded) clearSubscriptionReference(store, tenant);
  audit(
    "stripe_webhook_suspend",
    req,
    `tenant=${tenant} reason=${String(suspendReason)} subscription_ref=${subscriptionEnded ? "cleared" : "kept"}`,
  );
}

function resolveExistingTenant(
  store: Store,
  tenantRef: string | null,
  findFallbackTenantId: () => string | null,
): { tenant: string | null; reason: string | null } {
  if (!tenantRef) {
    const tenant = findFallbackTenantId();
    return tenant
      ? { tenant, reason: null }
      : { tenant: null, reason: WEBHOOK_IGNORE_REASON.NO_TENANT };
  }
  if (!store.tenantExists(tenantRef))
    return { tenant: null, reason: WEBHOOK_IGNORE_REASON.UNKNOWN_TENANT };
  return { tenant: tenantRef, reason: null };
}

function mandantDesEreignisses(
  store: Store,
  { action, tenantRef, subscriptionId, customerId }: Interpreted,
): { tenant: string | null; reason: string | null } {
  return resolveExistingTenant(store, tenantRef, () => {
    if (action !== WEBHOOK_ACTION.MONEY) return store.findTenantBySubscription(subscriptionId)?.id ?? null;
    return customerId ? (store.findTenantByCustomer(customerId)?.id ?? null) : null;
  });
}

function unresolvedTenantDetail(reason: string | null, tenantRef: string | null): string {
  if (reason === WEBHOOK_IGNORE_REASON.UNKNOWN_TENANT) return `tenant=${String(tenantRef)} ${reason}`;
  return String(reason);
}

async function resolvePaymentMethodType({
  billing,
  paymentMethodType,
  paymentMethodId,
}: {
  billing: Billing | undefined;
  paymentMethodType: string | null | undefined;
  paymentMethodId: string;
}): Promise<string | null> {
  if (paymentMethodType) return paymentMethodType;
  if (!billing) return null;
  try {
    return await billing.retrievePaymentMethodType(paymentMethodId);
  } catch {
    return null;
  }
}

async function bindPaymentMethodFromEventIfMissing({
  store,
  billing,
  tenant,
  event: { customerId, paymentMethodId, paymentMethodType },
}: {
  store: Store;
  billing: Billing | undefined;
  tenant: string;
  event: Pick<Interpreted, "customerId" | "paymentMethodId" | "paymentMethodType">;
}): Promise<void> {
  if (!customerId || !paymentMethodId) return;
  if (hasCardOnFile(store.tenantStripe(tenant))) return;
  if (!customerMatches(store, tenant, customerId)) return;
  const typ = await resolvePaymentMethodType({ billing, paymentMethodType, paymentMethodId });
  bindPaymentMethodOnTenant(store, tenant, { paymentMethodId, paymentMethodType: typ });
}

function foreignStoredSubscription(store: Store, tenant: string, subscriptionId: string | null): string | null {
  const stored = store.tenantSubscription(tenant).subscriptionId;
  if (!stored || subscriptionId == null || tenantHoldsSubscription(store, tenant, subscriptionId)) return null;
  return stored;
}

function rejectForeignSubscription({
  store,
  tenant,
  action,
  subscriptionId,
  audit,
  req,
}: {
  store: Store;
  tenant: string;
  action: string;
  subscriptionId: string | null;
  audit: Audit;
  req: unknown;
}): { alarm: Alarm } | null {
  if (!CANCEL_STATE_ACTIONS.has(action)) return null;
  const stored = foreignStoredSubscription(store, tenant, subscriptionId);
  if (!stored) return null;
  audit("stripe_webhook_subscription_conflict", req, `tenant=${tenant} stored=${stored} event=${String(subscriptionId)}`);
  return {
    alarm: {
      prefix: SUBSCRIPTION_CONFLICT_ALARM_SMS_PREFIX,
      detail: `tenant=${tenant} gespeichert=${stored} ereignis=${String(subscriptionId)}`,
    },
  };
}

function rejectNotHeldSuspend({
  store,
  tenant,
  subscriptionId,
  audit,
  req,
}: {
  store: Store;
  tenant: string;
  subscriptionId: string | null;
  audit: Audit;
  req: unknown;
}): boolean {
  if (!foreignStoredSubscription(store, tenant, subscriptionId)) return false;
  audit("stripe_webhook_ignored", req, `action=${WEBHOOK_ACTION.SUSPEND} tenant=${tenant} reason=not_held_subscription`);
  return true;
}

export async function applyStripeWebhook(
  event: StripeEvent,
  {
    store,
    accounts,
    sessions,
    audit,
    req,
    provision,
    billing,
    numberProvisioner,
    workos,
    auditStore,
    sipRegistrar,
  }: Deps,
): Promise<Outcome | undefined> {
  const interpreted = interpretStripeEvent(event);
  const {
    action, tenantRef, subscriptionId, planSlug, currentPeriodEnd, currentPeriodStart,
    customerId, paymentMethodId, paymentMethodType, cancelAtPeriodEnd, suspendReason,
  } = interpreted;
  if (action === WEBHOOK_ACTION.IGNORE) return;
  if (action === WEBHOOK_ACTION.MONEY) return applyMoneyEvent(event, interpreted, { store, audit, req });
  const { tenant, reason: unresolved } = mandantDesEreignisses(store, interpreted);
  if (!tenant) {
    audit("stripe_webhook_ignored", req, `action=${action} ${unresolvedTenantDetail(unresolved, tenantRef)}`);
    return;
  }
  const conflict = rejectForeignSubscription({ store, tenant, action, subscriptionId, audit, req });
  if (conflict) return conflict;
  if (action === WEBHOOK_ACTION.CANCEL_SCHEDULED) {
    if (planSlug != null && !isKnownPlanSlug(planSlug)) {
      audit("stripe_webhook_ignored", req, `action=${action} tenant=${tenant} unknown_plan`);
      return;
    }
    const patch: SubscriptionPatch = { cancelAtPeriodEnd: true };
    if (subscriptionId != null) patch.subscriptionId = subscriptionId;
    if (planSlug != null) patch.planSlug = planSlug;
    if (currentPeriodEnd != null) patch.currentPeriodEnd = currentPeriodEnd;
    if (currentPeriodStart != null) patch.currentPeriodStart = currentPeriodStart;
    store.setTenantSubscription(tenant, patch);
    audit(
      "stripe_webhook_cancel_scheduled",
      req,
      `tenant=${tenant} current_period_end=${String(currentPeriodEnd ?? "unknown")}`,
    );
    return { cancelScheduled: true };
  }
  if (action === WEBHOOK_ACTION.ACTIVATE) {
    if (planSlug != null && !isKnownPlanSlug(planSlug)) {
      audit("stripe_webhook_ignored", req, `action=${action} tenant=${tenant} unknown_plan`);
      return;
    }
    const patch: SubscriptionPatch = {};
    if (subscriptionId != null) patch.subscriptionId = subscriptionId;
    if (planSlug != null) patch.planSlug = planSlug;
    if (currentPeriodEnd != null) patch.currentPeriodEnd = currentPeriodEnd;
    if (currentPeriodStart != null) patch.currentPeriodStart = currentPeriodStart;
    if (cancelAtPeriodEnd != null) patch.cancelAtPeriodEnd = cancelAtPeriodEnd;
    store.setTenantSubscription(tenant, patch);
    await bindPaymentMethodFromEventIfMissing({
      store,
      billing,
      tenant,
      event: { customerId, paymentMethodId, paymentMethodType },
    });
    const { profile, activated, provisioned, budgetPeriodStarted } = await activatePaidTenant({
      store, accounts, provision, billing, tenant,
    });
    audit(
      "stripe_webhook_activate",
      req,
      `tenant=${tenant} ${profileAuditDetail(profile)} ${provisionAuditDetail(provisioned)} budget_period=${budgetPeriodStarted ? "reset" : "kept"}`,
    );
    if (activated) return { activated: true };
    return {
      activated: false,
      alarm: {
        prefix: ACTIVATION_PENDING_ALARM_SMS_PREFIX,
        detail: `tenant=${tenant} ${provisionAuditDetail(provisioned)}`,
      },
    };
  }
  if (rejectNotHeldSuspend({ store, tenant, subscriptionId, audit, req })) return;
  const endedViaCancellation = store.tenantSubscription(tenant).cancelAtPeriodEnd;
  await accounts.setStatus(tenant, "suspended");
  await store.setSuspendedAtIfAbsent(tenant);
  await sessions.invalidateByTenant(tenant);
  clearEndedSubscriptionRefAndAudit({ store, tenant, suspendReason, audit, req });
  if (endedViaCancellation) {
    try {
      await attemptContractEndCleanup({ store, numberProvisioner, workos, auditStore, tenantId: tenant, sipRegistrar });
    } catch (fehler) {
      const grund = fehler instanceof Error ? fehler.message : String(fehler);
      console.error(`[contract-end] Aufraeumen fehlgeschlagen tenant=${tenant}: ${grund}`);
    }
  }
  return { suspended: true };
}

async function applyMoneyEvent(
  event: StripeEvent,
  interpreted: Interpreted,
  { store, audit, req }: { store: Store; audit: Audit; req: unknown },
): Promise<Outcome> {
  const { tenantRef, moneyAction, moneyAlarm } = interpreted;
  const eventType = event.type;
  const eventId = event.id ?? "unknown";
  audit("stripe_money_event", req, `type=${String(eventType)} event=${eventId} action=${String(moneyAction)}`);
  const { tenant, reason: unresolved } = mandantDesEreignisses(store, interpreted);
  if (!tenant) {
    audit(
      "stripe_money_event_ignored",
      req,
      `type=${String(eventType)} event=${eventId} ${unresolvedTenantDetail(unresolved, tenantRef)}`,
    );
    return { action: WEBHOOK_ACTION.MONEY, tenant: null, alarm: null };
  }
  await applyMoneyAction(store, tenant, moneyAction);
  return {
    action: WEBHOOK_ACTION.MONEY,
    tenant,
    alarm: moneyAlarm
      ? { prefix: MONEY_EVENT_ALARM_SMS_PREFIX, detail: `type=${String(eventType)} tenant=${tenant}` }
      : null,
  };
}

async function applyMoneyAction(store: Store, tenant: string, moneyAction: string | undefined): Promise<void> {
  switch (moneyAction) {
    case MONEY_ACTION.WARN:
      return;
    case MONEY_ACTION.REVOKE_PERIOD_CREDIT:
      store.setTenantSubscription(tenant, { periodCreditRevoked: true });
      return;
    case MONEY_ACTION.HOLD_OUTBOUND:
      await store.setBillingHold(tenant, { reason: "paused" });
      return;
    case MONEY_ACTION.GRACE_THEN_HOLD:
      await store.setBillingHold(tenant, {
        reason: "payment_action",
        dueAtIso: graceDueAtIso(jetztDatum().toISOString()),
      });
      return;
    default:
      return;
  }
}

const webhookLock: <T>(key: string, fn: () => Promise<T>) => Promise<T> = makeKeyedChainMutex();

const lastAppliedByStore = new WeakMap<Store, Map<string, Anchor>>();

function lastAppliedOf(store: Store): Map<string, Anchor> {
  const vorhanden = lastAppliedByStore.get(store);
  if (vorhanden) return vorhanden;
  const neu = new Map<string, Anchor>();
  lastAppliedByStore.set(store, neu);
  return neu;
}

function eventAnchorOf(event: StripeEvent, action: string): Anchor {
  return { eventId: event.id ?? null, createdAt: Number(event.created), action };
}

function isStaleEvent(lastApplied: Anchor | undefined, candidate: Anchor): boolean {
  if (!lastApplied) return false;
  if (candidate.eventId != null && candidate.eventId === lastApplied.eventId) return true;
  if (!Number.isFinite(lastApplied.createdAt)) return false;
  if (!Number.isFinite(candidate.createdAt)) return false;
  if (candidate.createdAt < lastApplied.createdAt) return true;
  if (candidate.createdAt > lastApplied.createdAt) return false;
  if (candidate.action === WEBHOOK_ACTION.SUSPEND && lastApplied.action !== WEBHOOK_ACTION.SUSPEND) {
    return false;
  }
  return true;
}

const CANCEL_STATE_ACTIONS: ReadonlySet<string> = Object.freeze(new Set([WEBHOOK_ACTION.ACTIVATE, WEBHOOK_ACTION.CANCEL_SCHEDULED]));

async function cancelAtPeriodEndAtStripe(billing: Billing | undefined, subscriptionId: string): Promise<boolean | null> {
  if (!billing) return null;
  try {
    const abo = await billing.retrieveSubscription(subscriptionId);
    return typeof abo.cancelAtPeriodEnd === "boolean" ? abo.cancelAtPeriodEnd : null;
  } catch {
    return null;
  }
}

function tenantHoldsSubscription(store: Store, tenant: string, subscriptionId: string | null): boolean {
  return store.tenantSubscription(tenant).subscriptionId === subscriptionId;
}

async function syncCancelStateFromStripe(
  interpreted: Interpreted,
  { store, billing }: Pick<Deps, "store" | "billing">,
): Promise<void> {
  const { action, subscriptionId } = interpreted;
  if (!CANCEL_STATE_ACTIONS.has(action) || !subscriptionId) return;
  const { tenant } = mandantDesEreignisses(store, interpreted);
  if (!tenant || !tenantHoldsSubscription(store, tenant, subscriptionId)) return;
  const atStripe = await cancelAtPeriodEndAtStripe(billing, subscriptionId);
  if (atStripe === null || !tenantHoldsSubscription(store, tenant, subscriptionId)) return;
  if (store.tenantSubscription(tenant).cancelAtPeriodEnd === atStripe) return;
  store.setTenantSubscription(tenant, { cancelAtPeriodEnd: atStripe });
}

function nutzbaresRegister(register: Register | null | undefined): Register | null | undefined {
  return FUNKTION.safeParse(register?.mitSchluessel).success ? register : null;
}

function hatteWirkung(outcome: Outcome | undefined): boolean {
  return outcome !== undefined && outcome.tenant !== null;
}

async function applyInProcess({ key, candidate, event }: SerializedEvent, deps: Deps): Promise<Outcome | undefined> {
  const lastAppliedByKey = lastAppliedOf(deps.store);
  const stale = isStaleEvent(lastAppliedByKey.get(key), candidate);
  const outcome = stale ? undefined : await applyStripeWebhook(event, deps);
  if (!stale) lastAppliedByKey.set(key, candidate);
  return outcome;
}

function applyWithRegister(
  register: Register,
  { key, candidate, event }: SerializedEvent,
  deps: Deps,
): Promise<Outcome | undefined> {
  return register.mitSchluessel(key, async ({ letzter, eintragen }) => {
    if (isStaleEvent(letzter, candidate)) return undefined;
    const { tenant } = mandantDesEreignisses(deps.store, interpretStripeEvent(event));
    const outcome = await applyStripeWebhook(event, deps);
    if (!hatteWirkung(outcome)) return outcome;
    await deps.store.drainFlushes();
    await deps.store.tarifDeckeSchreiben?.(tenant);
    await eintragen(candidate);
    return outcome;
  });
}

export async function applyStripeWebhookSerialized(event: StripeEvent, deps: Deps): Promise<Outcome | undefined> {
  const interpreted = interpretStripeEvent(event);
  if (interpreted.action === WEBHOOK_ACTION.IGNORE) return;
  const key = interpreted.subscriptionId ?? interpreted.tenantRef ?? interpreted.customerId;
  if (!key) return applyStripeWebhook(event, deps);
  const candidate = eventAnchorOf(event, interpreted.action);
  const register = nutzbaresRegister(deps.store.stripeEreignisRegister);
  const ereignis = { key, candidate, event };
  return webhookLock(key, async () => {
    const outcome = register
      ? await applyWithRegister(register, ereignis, deps)
      : await applyInProcess(ereignis, deps);
    await syncCancelStateFromStripe(interpreted, deps);
    return outcome;
  });
}
