import { z } from "zod";
import { KAUF_OHNE_KONTO_MERKMAL } from "../begriffe/abrechnung.ts";
import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import { paymentMethodTypeOf } from "./webhook.ts";
import type { ProWechsel } from "./pro-wechsel.ts";
import { CustomerMissingError, PaymentAuthenticationRequiredError } from "./errors.ts";
import { declineOf, declineDetail, attachProviderDecline } from "./decline.ts";
import { anfrage as anfrageJs } from "../utils/anfrage.ts";
import { umhuelleAnbieter } from "../utils/anbieter-messung.ts";
import { HTTP_NOT_FOUND } from "../utils/http.ts";
import { widerrufZustimmungText } from "../i18n/widerruf-zustimmung-text.ts";

const paymentMethodTypeVon: (paymentMethod: unknown) => string | null = paymentMethodTypeOf;
const anfrage: (
  url: string,
  optionen: { method: string; headers: Kopfzeilen; body?: URLSearchParams; fristMs: number },
) => Promise<Antwort> = anfrageJs;
const parseJson: (text: string) => FehlerKoerper = JSON.parse;
const ABO_LISTE = z.array(z.unknown());
const SITZUNGEN_EINES_KUNDEN = z.array(z.object({ id: z.string().min(1) }).passthrough());
const SITZUNG = z.object({
  status: z.enum(["open", "complete", "expired"]),
  customer: z.string().nullish().catch(null),
  metadata: z.record(z.string(), z.string()).catch({}),
});
const EREIGNIS_SEITE = z.array(z.object({ id: z.string() }).passthrough());
const PORTAL_SITZUNG = z.object({ url: z.string().min(1) });
const STRIPE_KONFIG = z.object({
  billing: z.object({
    stripeSecretKey: z.string().catch(""),
    stripeApiBase: z.string(),
    paymentCurrency: z.string(),
  }),
});

interface StripeFehler {
  code?: unknown;
  param?: unknown;
  [feld: string]: unknown;
}

interface FehlerKoerper {
  error?: StripeFehler;
}

interface StripeAntwort extends FehlerKoerper {
  id?: string;
  data?: unknown;
  has_more?: unknown;
  url?: string;
  client_secret?: string;
  unit_amount?: unknown;
  currency?: unknown;
  metadata?: { plan_slug?: string } | null;
  status?: unknown;
  cancel_at_period_end?: unknown;
}

interface Antwort {
  ok: boolean;
  status: number;
  json(): Promise<StripeAntwort>;
  text(): Promise<string>;
}

type Kopfzeilen = Record<string, string>;

const CUSTOMERS_PATH = "/v1/customers";
const CHECKOUT_SESSIONS_PATH = "/v1/checkout/sessions";
const SUBSCRIPTIONS_PATH = "/v1/subscriptions";
const EVENTS_PATH = "/v1/events";
const EREIGNISSE_JE_SEITE = "100";
const PORTAL_SESSIONS_PATH = "/v1/billing_portal/sessions";
const PAYMENT_METHODS_PATH = "/v1/payment_methods";
const PRICES_PATH = "/v1/prices";
const INVOICES_PATH = "/v1/invoices";
const SCHEDULES_PATH = "/v1/subscription_schedules";
const SETUP_INTENTS_PATH = "/v1/setup_intents";
const CHECKOUT_SUBSCRIPTION_MODE = "subscription";
const PAYMENT_METHOD_COLLECTION_ALWAYS = "always";
const CONSENT_REQUIRED = "required";
const AUTOMATIC_TAX_ENABLED = "true";
const BILLING_ADDRESS_REQUIRED = "required";
const BILLING_ADDRESS_AUTO = "auto";
const CUSTOMER_UPDATE_AUTO = "auto";
const TAX_ID_COLLECTION_ENABLED = "true";

const RESOURCE_MISSING_CODE = "resource_missing";
const CUSTOMER_PARAM = "customer";

const AUTHENTICATION_REQUIRED_CODE = "authentication_required";

export const STRIPE_API_VERSION = "2026-05-27.dahlia";

const STRIPE_LESEN_FRIST_MS = 10_000;
const STRIPE_SCHREIBEN_FRIST_MS = 15_000;
const STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS = 30_000;

function stripeKonfig(): z.infer<typeof STRIPE_KONFIG>["billing"] {
  return STRIPE_KONFIG.parse(konfiguration()).billing;
}

function authHeaders(extra: Kopfzeilen = {}): Kopfzeilen {
  const { stripeSecretKey } = stripeKonfig();
  if (!stripeSecretKey) throw new Error("Stripe Billing: STRIPE_SECRET_KEY fehlt");
  return {
    Authorization: `Bearer ${stripeSecretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
    "Stripe-Version": STRIPE_API_VERSION,
    ...extra,
  };
}

function failureMessage(op: string, status: number, detail = ""): string {
  return `Stripe ${op} fehlgeschlagen: HTTP ${String(status)} ${detail}`.trimEnd();
}

function mitStatus<E extends Error>(err: E, status: number): E & { providerStatus: number } {
  return Object.assign(err, { providerStatus: status });
}

function assertOk(res: Antwort, op: string): void {
  if (!res.ok) throw mitStatus(new Error(failureMessage(op, res.status)), res.status);
}

async function readErrorBody(res: Antwort): Promise<FehlerKoerper> {
  try {
    return parseJson(await res.text());
  } catch {
    return {};
  }
}

function meldungOhneRohtext(body: FehlerKoerper | null): string {
  const { param, message } = body?.error ?? {};
  return [typeof param === "string" ? `param=${param}` : "", typeof message === "string" ? message : ""].filter(Boolean).join(" ");
}

async function leseJsonKoerper(res: Antwort): Promise<StripeAntwort> {
  try {
    return await res.json();
  } catch (err) {
    if (err instanceof SyntaxError) return {};
    throw err;
  }
}

function billingErrorFor(errorBody: FehlerKoerper | null | undefined, message: string): Error {
  const err: StripeFehler = errorBody?.error ?? {};
  if (err.code === AUTHENTICATION_REQUIRED_CODE)
    return new PaymentAuthenticationRequiredError(message);
  if (err.code === RESOURCE_MISSING_CODE && err.param === CUSTOMER_PARAM)
    return new CustomerMissingError(message);
  return new Error(message);
}

function classifiedError({
  body,
  op,
  status,
  detail = "",
}: {
  body: FehlerKoerper;
  op: string;
  status: number;
  detail?: string;
}) {
  const decline = declineOf(body);
  const nachtrag = [declineDetail(decline), detail].filter(Boolean).join(" ");
  const err = attachProviderDecline(billingErrorFor(body, failureMessage(op, status, nachtrag)), decline);
  return mitStatus(err, status);
}

async function assertOkWithDetail(res: Antwort, op: string): Promise<void> {
  if (res.ok) return;
  const body = await readErrorBody(res);
  throw classifiedError({ body, op, status: res.status, detail: meldungOhneRohtext(body) });
}

const url = (path: string): string => stripeKonfig().stripeApiBase + path;

async function leseEreignisSeite(seitSekunden: number, nach: string | null) {
  const abfrage = new URLSearchParams({ "created[gte]": String(seitSekunden), limit: EREIGNISSE_JE_SEITE });
  if (nach) abfrage.set("starting_after", nach);
  const res = await anfrage(`${url(EVENTS_PATH)}?${abfrage.toString()}`, {
    method: "GET",
    headers: authHeaders(),
    fristMs: STRIPE_LESEN_FRIST_MS,
  });
  assertOk(res, "listEvents");
  const json: StripeAntwort = await res.json().catch(() => ({}));
  return { ereignisse: EREIGNIS_SEITE.parse(json.data), weitere: json.has_more === true };
}

async function stripeJson(
  op: string,
  pfad: string,
  {
    method = "GET",
    body,
    kopfzeilen,
    fristMs = STRIPE_LESEN_FRIST_MS,
  }: { method?: string; body?: URLSearchParams; kopfzeilen?: Kopfzeilen; fristMs?: number } = {},
): Promise<StripeAntwort> {
  const res = await anfrage(url(pfad), {
    method,
    headers: authHeaders(kopfzeilen),
    ...(body ? { body } : {}),
    fristMs,
  });
  await assertOkWithDetail(res, op);
  return res.json();
}

async function leseSitzungen(op: string, customerId: string, status: "open" | "complete") {
  const abfrage = `customer=${encodeURIComponent(customerId)}&status=${status}&limit=100`;
  const json = await stripeJson(op, `${CHECKOUT_SESSIONS_PATH}?${abfrage}`);
  if (json.has_more === true) throw new Error(`${op}: mehr als eine Seite Sitzungen`);
  return SITZUNGEN_EINES_KUNDEN.parse(json.data);
}

function stripeSchreiben(op: string, pfad: string, felder: Record<string, string> = {}): Promise<StripeAntwort> {
  return stripeJson(op, pfad, { method: "POST", body: new URLSearchParams(felder), fristMs: STRIPE_SCHREIBEN_FRIST_MS });
}

type PortalAblauf = { abo: string } | ProWechsel;

function setzeAblauf(body: URLSearchParams, ablauf: PortalAblauf, returnUrl: string): void {
  if (!("posten" in ablauf)) {
    body.set("flow_data[type]", "subscription_cancel");
    body.set("flow_data[subscription_cancel][subscription]", ablauf.abo);
    return;
  }
  body.set("flow_data[type]", "subscription_update_confirm");
  body.set("flow_data[subscription_update_confirm][subscription]", ablauf.abo);
  body.set("flow_data[subscription_update_confirm][items][0][id]", ablauf.posten);
  body.set("flow_data[subscription_update_confirm][items][0][quantity]", "1");
  body.set("flow_data[subscription_update_confirm][items][0][price]", ablauf.preis);
  body.set("flow_data[after_completion][type]", "redirect");
  body.set("flow_data[after_completion][redirect][return_url]", returnUrl);
}

export type CheckoutOberflaeche =
  | { art: "seite"; successUrl: string; cancelUrl: string }
  | { art: "elements"; returnUrl: string };

export const stripeBilling = umhuelleAnbieter("stripe", {
  async createCustomer({ tenantRef }: { tenantRef: string }) {
    const body = new URLSearchParams();
    body.set("metadata[tenant_ref]", tenantRef);
    const res = await anfrage(url(CUSTOMERS_PATH), {
      method: "POST",
      headers: authHeaders(),
      body,
      fristMs: STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS,
    });
    assertOk(res, "createCustomer");
    const json: StripeAntwort = await res.json().catch(() => ({}));
    return { customerId: json.id };
  },

  async updateCustomerEmail(customerId: string, email: string): Promise<void> {
    await stripeSchreiben("updateCustomerEmail", `${CUSTOMERS_PATH}/${encodeURIComponent(customerId)}`, { email });
  },

  async createSubscriptionCheckoutSession({
    tenantRef,
    customerId,
    priceId,
    planSlug,
    oberflaeche,
    einrichtungPriceId,
    locale,
  }: ({ tenantRef: string; customerId: string } | { tenantRef?: undefined; customerId?: undefined }) & {
    priceId: string;
    planSlug: string;
    oberflaeche: CheckoutOberflaeche;
    einrichtungPriceId?: string | undefined;
    locale?: "de" | "en" | undefined;
  }) {
    const body = new URLSearchParams({
      mode: CHECKOUT_SUBSCRIPTION_MODE,
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      allow_promotion_codes: "true",
      payment_method_collection: PAYMENT_METHOD_COLLECTION_ALWAYS,
      "automatic_tax[enabled]": AUTOMATIC_TAX_ENABLED,
      billing_address_collection: oberflaeche.art === "elements" ? BILLING_ADDRESS_AUTO : BILLING_ADDRESS_REQUIRED,
      "tax_id_collection[enabled]": TAX_ID_COLLECTION_ENABLED,
    });
    if (customerId) {
      body.set("customer", customerId);
      body.set("customer_update[address]", CUSTOMER_UPDATE_AUTO);
      body.set("customer_update[name]", CUSTOMER_UPDATE_AUTO);
      body.set("metadata[tenant_ref]", tenantRef);
      body.set("subscription_data[metadata][tenant_ref]", tenantRef);
    } else {
      body.set(`metadata[${KAUF_OHNE_KONTO_MERKMAL}]`, "1");
    }
    if (oberflaeche.art === "seite") {
      body.set("success_url", oberflaeche.successUrl);
      body.set("cancel_url", oberflaeche.cancelUrl);
      body.set("consent_collection[terms_of_service]", CONSENT_REQUIRED);
      body.set("custom_text[terms_of_service_acceptance][message]", widerrufZustimmungText(locale ?? "en"));
    } else {
      body.set("ui_mode", "elements");
      body.set("return_url", oberflaeche.returnUrl);
      body.set("name_collection[individual][enabled]", "true");
      body.set("name_collection[individual][optional]", "true");
    }
    if (einrichtungPriceId) {
      body.set("line_items[1][price]", einrichtungPriceId);
      body.set("line_items[1][quantity]", "1");
    }
    body.set("subscription_data[metadata][plan_slug]", planSlug);
    if (locale) {
      body.set("locale", locale);
      body.set("subscription_data[metadata][sprache]", locale);
    }
    const res = await anfrage(url(CHECKOUT_SESSIONS_PATH), {
      method: "POST",
      headers: authHeaders(),
      body,
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    await assertOkWithDetail(res, "createSubscriptionCheckoutSession");
    const json = await leseJsonKoerper(res);
    if (oberflaeche.art === "elements") return { url: json.url, sessionId: json.id, clientSecret: json.client_secret };
    return { url: json.url, sessionId: json.id };
  },

  async listOpenCheckoutSessions(customerId: string): Promise<{ id: string }[]> {
    return leseSitzungen("listOpenCheckoutSessions", customerId, "open");
  },

  async listCompletedCheckoutSessions(customerId: string): Promise<{ id: string }[]> {
    return leseSitzungen("listCompletedCheckoutSessions", customerId, "complete");
  },

  async expireCheckoutSession(sessionId: string): Promise<void> {
    const res = await anfrage(`${url(CHECKOUT_SESSIONS_PATH)}/${encodeURIComponent(sessionId)}/expire`, {
      method: "POST",
      headers: authHeaders(),
      body: new URLSearchParams(),
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    await assertOkWithDetail(res, "expireCheckoutSession");
  },

  async retrieveCheckoutSession(sessionId: string) {
    const json = await stripeJson("retrieveCheckoutSession", `${CHECKOUT_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`);
    const { status, customer, metadata } = SITZUNG.parse(json);
    return { status, customerId: customer ?? null, metadata };
  },

  async setCheckoutSessionMetadata(sessionId: string, metadata: Readonly<Record<string, string>>): Promise<void> {
    const body = new URLSearchParams();
    for (const [name, wert] of Object.entries(metadata)) body.set(`metadata[${name}]`, wert);
    const res = await anfrage(`${url(CHECKOUT_SESSIONS_PATH)}/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: authHeaders(),
      body,
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    await assertOkWithDetail(res, "setCheckoutSessionMetadata");
  },

  async retrievePaymentMethodType(paymentMethodId: string) {
    const res = await anfrage(`${url(PAYMENT_METHODS_PATH)}/${paymentMethodId}`, {
      method: "GET",
      headers: authHeaders(),
      fristMs: STRIPE_LESEN_FRIST_MS,
    });
    assertOk(res, "retrievePaymentMethodType");
    return paymentMethodTypeVon(await res.json().catch(() => ({})));
  },

  async retrievePriceAmount(priceId: string) {
    const res = await anfrage(`${url(PRICES_PATH)}/${priceId}`, {
      method: "GET",
      headers: authHeaders(),
      fristMs: STRIPE_LESEN_FRIST_MS,
    });
    assertOk(res, "retrievePriceAmount");
    const json: StripeAntwort = await res.json().catch(() => ({}));
    return {
      unitAmountCents: Number.isInteger(json.unit_amount) ? json.unit_amount : null,
      currency: typeof json.currency === "string" ? json.currency : null,
    };
  },

  async createPortalSession({
    customerId,
    returnUrl,
    ablauf,
  }: {
    customerId: string;
    returnUrl: string;
    ablauf?: PortalAblauf | null | undefined;
  }) {
    const body = new URLSearchParams({ customer: customerId, return_url: returnUrl });
    if (ablauf) setzeAblauf(body, ablauf, returnUrl);
    const res = await anfrage(url(PORTAL_SESSIONS_PATH), {
      method: "POST",
      headers: authHeaders(),
      body,
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    assertOk(res, "createPortalSession");
    return PORTAL_SITZUNG.parse(await res.json());
  },

  async listCustomerSubscriptions(customerId: string): Promise<unknown[]> {
    const abfrage = `customer=${encodeURIComponent(customerId)}&status=all&limit=100&expand[]=data.default_payment_method&expand[]=data.customer`;
    const json = await stripeJson("listCustomerSubscriptions", `${SUBSCRIPTIONS_PATH}?${abfrage}`);
    if (json.has_more === true) throw new Error("listCustomerSubscriptions: mehr als eine Seite Abos");
    return ABO_LISTE.parse(json.data);
  },

  async listEvents({ seitSekunden }: { seitSekunden: number }): Promise<unknown[]> {
    const alle: { id: string }[] = [];
    let nach: string | null = null;
    for (;;) {
      const seite = await leseEreignisSeite(seitSekunden, nach);
      alle.push(...seite.ereignisse);
      const letztes = seite.ereignisse.at(-1);
      if (!seite.weitere || !letztes) return alle;
      nach = letztes.id;
    }
  },

  async retrieveSubscriptionDetails(subscriptionId: string): Promise<unknown> {
    const abfrage = new URLSearchParams([
      ["expand[]", "schedule"],
      ["expand[]", "default_payment_method"],
      ["expand[]", "customer.invoice_settings.default_payment_method"],
    ]);
    const pfad = `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(subscriptionId)}?${abfrage.toString()}`;
    return stripeJson("retrieveSubscriptionDetails", pfad);
  },

  async listCustomerInvoices(
    customerId: string,
    nur: { subscription?: string; status?: "open" } = {},
  ): Promise<unknown> {
    const abfrage = new URLSearchParams({ customer: customerId, limit: "100", ...nur });
    const json = await stripeJson("listCustomerInvoices", `${INVOICES_PATH}?${abfrage.toString()}`);
    return json.data;
  },

  async previewNextInvoice(quelle: { subscription: string } | { schedule: string }): Promise<unknown> {
    return stripeJson("previewNextInvoice", `${INVOICES_PATH}/create_preview`, {
      method: "POST",
      body: new URLSearchParams(quelle),
    });
  },

  async previewPlanChange({
    abo,
    posten,
    preis,
    prorationDate,
  }: {
    abo: string;
    posten: string;
    preis: string;
    prorationDate: number;
  }): Promise<unknown> {
    return stripeJson("previewPlanChange", `${INVOICES_PATH}/create_preview`, {
      method: "POST",
      body: new URLSearchParams({
        subscription: abo,
        "subscription_details[items][0][id]": posten,
        "subscription_details[items][0][price]": preis,
        "subscription_details[proration_behavior]": "always_invoice",
        "subscription_details[proration_date]": String(prorationDate),
      }),
    });
  },

  async setSubscriptionCancellation(subscriptionId: string, felder: Record<string, string>): Promise<void> {
    const pfad = `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(subscriptionId)}`;
    await stripeSchreiben("setSubscriptionCancellation", pfad, felder);
  },

  async createSubscriptionSchedule(subscriptionId: string): Promise<unknown> {
    return stripeSchreiben("createSubscriptionSchedule", SCHEDULES_PATH, { from_subscription: subscriptionId });
  },

  async updateSubscriptionSchedule(scheduleId: string, felder: Record<string, string>): Promise<void> {
    await stripeSchreiben("updateSubscriptionSchedule", `${SCHEDULES_PATH}/${encodeURIComponent(scheduleId)}`, felder);
  },

  async setSubscriptionMetadata(subscriptionId: string, merkmale: Record<string, string>): Promise<void> {
    const felder = Object.fromEntries(Object.entries(merkmale).map(([name, wert]) => [`metadata[${name}]`, wert]));
    await stripeSchreiben("setSubscriptionMetadata", `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(subscriptionId)}`, felder);
  },

  async releaseSubscriptionSchedule(scheduleId: string): Promise<void> {
    await stripeSchreiben("releaseSubscriptionSchedule", `${SCHEDULES_PATH}/${encodeURIComponent(scheduleId)}/release`);
  },

  async voidInvoice(invoiceId: string): Promise<void> {
    await stripeSchreiben("voidInvoice", `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}/void`);
  },

  async payInvoice(invoiceId: string, paymentMethodId: string): Promise<void> {
    await stripeJson("payInvoice", `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}/pay`, {
      method: "POST",
      body: new URLSearchParams({ payment_method: paymentMethodId, off_session: "false" }),
      fristMs: STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS,
    });
  },

  async changeSubscriptionPlan({ abo, posten, preis, prorationDate }: Omit<ProWechsel, "kuendigungVorgemerkt"> & { prorationDate: number }): Promise<void> {
    await stripeJson("changeSubscriptionPlan", `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(abo)}`, {
      method: "POST",
      body: new URLSearchParams({
        "items[0][id]": posten,
        "items[0][price]": preis,
        proration_behavior: "always_invoice",
        payment_behavior: "pending_if_incomplete",
        proration_date: String(prorationDate),
      }),
      kopfzeilen: { "Idempotency-Key": `pro-wechsel:${abo}:${String(prorationDate)}` },
      fristMs: STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS,
    });
  },

  async createSetupIntent(customerId: string): Promise<unknown> {
    return stripeSchreiben("createSetupIntent", SETUP_INTENTS_PATH, {
      customer: customerId,
      usage: "off_session",
      "automatic_payment_methods[enabled]": "true",
    });
  },

  async retrieveSetupIntent(setupIntentId: string): Promise<unknown> {
    try {
      return await stripeJson(
        "retrieveSetupIntent",
        `${SETUP_INTENTS_PATH}/${encodeURIComponent(setupIntentId)}`,
      );
    } catch (err) {
      if (Reflect.get(Object(err), "providerStatus") === HTTP_NOT_FOUND) return null;
      throw err;
    }
  },

  async setSubscriptionPaymentMethod(
    subscriptionId: string,
    paymentMethodId: string,
  ): Promise<void> {
    const pfad = `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(subscriptionId)}`;
    await stripeSchreiben("setSubscriptionPaymentMethod", pfad, {
      default_payment_method: paymentMethodId,
    });
  },

  async retrieveInvoice(invoiceId: string): Promise<unknown> {
    const abfrage = new URLSearchParams({ "expand[]": "payments.data.payment.payment_intent" });
    return stripeJson("retrieveInvoice", `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}?${abfrage.toString()}`);
  },

  async retrieveSubscription(subscriptionId: string) {
    const res = await anfrage(`${url(SUBSCRIPTIONS_PATH)}/${subscriptionId}`, {
      method: "GET",
      headers: authHeaders(),
      fristMs: STRIPE_LESEN_FRIST_MS,
    });
    assertOk(res, "retrieveSubscription");
    const json: StripeAntwort = await res.json().catch(() => ({}));
    return {
      planSlug: json.metadata?.plan_slug ?? null,
      status: typeof json.status === "string" ? json.status : null,
      cancelAtPeriodEnd: typeof json.cancel_at_period_end === "boolean" ? json.cancel_at_period_end : null,
    };
  },
});
