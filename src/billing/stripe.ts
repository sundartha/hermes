import { randomUUID } from "node:crypto";
import { z } from "zod";
import { APP_PATH, KAUF_OHNE_KONTO_MERKMAL } from "../begriffe/eingang.ts";
import { konfiguration } from "./konfiguration-bei-bedarf.ts";
import { paymentMethodTypeOf } from "./webhook.ts";
import type { Gutschrift, Tarifwechsel } from "./abo-entscheidung.ts";
import type { UnbestaetigteZahlung } from "./rechnung-ergebnis.ts";
import { CustomerMissingError, PaymentAuthenticationRequiredError } from "./errors.ts";
import { declineOf, declineDetail, attachProviderDecline } from "./decline.ts";
import { pauseVorVersuchMs } from "./pause-vor-versuch.ts";
import {
  anfrage as anfrageJs,
  HTTP_NOT_FOUND,
  HTTP_TOO_MANY_REQUESTS,
  messeWiederholung,
  monotonMs,
  stelleWecker,
  umhuelleAnbieter,
} from "../utils/eingang.ts";

const paymentMethodTypeVon: (paymentMethod: unknown) => string | null = paymentMethodTypeOf;
const einVersuch: (url: string, optionen: AnfrageOptionen) => Promise<Antwort> = anfrageJs;
const parseJson: (text: string) => FehlerKoerper = JSON.parse;
const ABO_LISTE = z.array(z.unknown());
const ABO_DER_SITZUNG =
  "expand[]=data.subscription&expand[]=data.subscription.customer&expand[]=data.subscription.default_payment_method&expand[]=data.subscription.latest_invoice&expand[]=data.subscription.discounts";
const SITZUNGEN_EINES_KUNDEN = z.array(z.object({ id: z.string().min(1) }).passthrough());
const SITZUNG = z.object({
  status: z.enum(["open", "complete", "expired"]),
  customer: z.string().nullish().catch(null),
  metadata: z.record(z.string(), z.string()).catch({}),
});
const KASSE = SITZUNG.transform(({ status, customer, metadata }) => ({ status, customerId: customer ?? null, metadata }));
const NEUE_RECHNUNG = z.object({ id: z.string().min(1) });
const EREIGNIS_SEITE = z.array(z.object({ id: z.string() }).passthrough());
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
  client_secret?: string;
  unit_amount?: unknown;
  currency?: unknown;
}

interface Antwort {
  ok: boolean;
  status: number;
  json(): Promise<StripeAntwort>;
  text(): Promise<string>;
}

type Kopfzeilen = Record<string, string>;

interface AnfrageOptionen {
  method: string;
  headers: Kopfzeilen;
  body?: URLSearchParams;
  fristMs: number;
}

export interface EinmalRechnung {
  kunde: string;
  merkmale: Readonly<Record<string, string>>;
  mitSteuer: boolean;
  schluessel: string;
}

const CUSTOMERS_PATH = "/v1/customers";
const CHECKOUT_SESSIONS_PATH = "/v1/checkout/sessions";
const SUBSCRIPTIONS_PATH = "/v1/subscriptions";
const EVENTS_PATH = "/v1/events";
const EREIGNISSE_JE_SEITE = "100";
const PAYMENT_METHODS_PATH = "/v1/payment_methods";
const PRICES_PATH = "/v1/prices";
const INVOICES_PATH = "/v1/invoices";
const INVOICE_ITEMS_PATH = "/v1/invoiceitems";
const SCHEDULES_PATH = "/v1/subscription_schedules";
const SETUP_INTENTS_PATH = "/v1/setup_intents";
const PAYMENT_INTENTS_PATH = "/v1/payment_intents";
const CHECKOUT_SUBSCRIPTION_MODE = "subscription";
const PAYMENT_METHOD_COLLECTION_ALWAYS = "always";
const AUTOMATIC_TAX_ENABLED = "true";
const BILLING_ADDRESS_AUTO = "auto";
const CUSTOMER_UPDATE_AUTO = "auto";

const RESOURCE_MISSING_CODE = "resource_missing";
const CUSTOMER_PARAM = "customer";

const AUTHENTICATION_REQUIRED_CODE = "authentication_required";

export const STRIPE_API_VERSION = "2026-05-27.dahlia";

const STRIPE_LESEN_FRIST_MS = 10_000;
const STRIPE_SCHREIBEN_FRIST_MS = 15_000;
const STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS = 30_000;
const HOECHSTENS_WIEDERHOLUNGEN = 4;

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

async function anfrage(ziel: string, { fristMs, ...optionen }: AnfrageOptionen): Promise<Antwort> {
  for (let wiederholung = 1; ; wiederholung += 1) {
    const beginn = monotonMs();
    const antwort = await einVersuch(ziel, { ...optionen, fristMs });
    if (antwort.status !== HTTP_TOO_MANY_REQUESTS || wiederholung > HOECHSTENS_WIEDERHOLUNGEN) return antwort;
    await readErrorBody(antwort);
    messeWiederholung("stripe", monotonMs() - beginn);
    const pauseMs = pauseVorVersuchMs(wiederholung, Math.random());
    await new Promise<void>((weiter) => stelleWecker(weiter, pauseMs));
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

async function leseSitzungen(op: string, customerId: string, auswahl: string) {
  const abfrage = `customer=${encodeURIComponent(customerId)}&limit=100&${auswahl}`;
  const json = await stripeJson(op, `${CHECKOUT_SESSIONS_PATH}?${abfrage}`);
  if (json.has_more === true) throw new Error(`${op}: mehr als eine Seite Sitzungen`);
  return SITZUNGEN_EINES_KUNDEN.parse(json.data);
}

function stripeSchreiben(op: string, pfad: string, felder: Record<string, string> = {}): Promise<StripeAntwort> {
  return stripeJson(op, pfad, { method: "POST", body: new URLSearchParams(felder), fristMs: STRIPE_SCHREIBEN_FRIST_MS });
}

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
    returnUrl,
    einrichtungPriceId,
    locale,
  }: ({ tenantRef: string; customerId: string } | { tenantRef?: undefined; customerId?: undefined }) & {
    priceId: string;
    planSlug: string;
    returnUrl: string;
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
      billing_address_collection: BILLING_ADDRESS_AUTO,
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
    body.set("ui_mode", "elements");
    body.set("return_url", returnUrl);
    body.set("name_collection[individual][enabled]", "true");
    body.set("name_collection[individual][optional]", "true");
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
      headers: authHeaders({ "Idempotency-Key": randomUUID() }),
      body,
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    await assertOkWithDetail(res, "createSubscriptionCheckoutSession");
    const json = await leseJsonKoerper(res);
    return { sessionId: json.id, clientSecret: json.client_secret };
  },

  async listOpenCheckoutSessions(customerId: string): Promise<{ id: string }[]> {
    return leseSitzungen("listOpenCheckoutSessions", customerId, "status=open");
  },

  async listCompletedCheckoutSessions(customerId: string): Promise<{ id: string }[]> {
    return leseSitzungen("listCompletedCheckoutSessions", customerId, `status=complete&${ABO_DER_SITZUNG}`);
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
    return KASSE.parse(await stripeJson("retrieveCheckoutSession", `${CHECKOUT_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`));
  },

  async setCheckoutSessionMetadata(sessionId: string, metadata: Readonly<Record<string, string>>) {
    const felder = Object.fromEntries(Object.entries(metadata).map(([name, wert]) => [`metadata[${name}]`, wert]));
    return KASSE.parse(await stripeSchreiben("setCheckoutSessionMetadata", `${CHECKOUT_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`, felder));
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

  async listCustomerSubscriptions(customerId: string): Promise<unknown[]> {
    const abfrage = `customer=${encodeURIComponent(customerId)}&status=all&limit=100&expand[]=data.default_payment_method&expand[]=data.customer&expand[]=data.latest_invoice&expand[]=data.discounts`;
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
    gutschrift,
  }: Tarifwechsel & { gutschrift: Gutschrift }): Promise<unknown> {
    return stripeJson("previewPlanChange", `${INVOICES_PATH}/create_preview`, {
      method: "POST",
      body: new URLSearchParams({
        subscription: abo,
        "subscription_details[items][0][id]": posten,
        "subscription_details[items][0][price]": preis,
        "subscription_details[billing_cycle_anchor]": "now",
        "subscription_details[proration_behavior]": "none",
        ...(gutschrift.cents > 0 && {
          "invoice_items[0][unit_amount]": String(-gutschrift.cents),
          "invoice_items[0][currency]": gutschrift.waehrung,
          "invoice_items[0][tax_behavior]": "inclusive",
          "invoice_items[0][discountable]": "false",
        }),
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

  async createOneTimeInvoice({ kunde, merkmale, mitSteuer, schluessel }: EinmalRechnung): Promise<string> {
    const body = new URLSearchParams({
      customer: kunde,
      collection_method: "charge_automatically",
      auto_advance: "false",
      pending_invoice_items_behavior: "exclude",
      "automatic_tax[enabled]": String(mitSteuer),
    });
    for (const [name, wert] of Object.entries(merkmale)) body.set(`metadata[${name}]`, wert);
    const json = await stripeJson("createOneTimeInvoice", INVOICES_PATH, {
      method: "POST",
      body,
      kopfzeilen: { "Idempotency-Key": schluessel },
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
    return NEUE_RECHNUNG.parse(json).id;
  },

  async addInvoiceItem({ kunde, rechnung, preis, schluessel }: { kunde: string; rechnung: string; preis: string; schluessel: string }): Promise<void> {
    await stripeJson("addInvoiceItem", INVOICE_ITEMS_PATH, {
      method: "POST",
      body: new URLSearchParams({ customer: kunde, invoice: rechnung, "pricing[price]": preis }),
      kopfzeilen: { "Idempotency-Key": schluessel },
      fristMs: STRIPE_SCHREIBEN_FRIST_MS,
    });
  },

  async finalizeInvoice(invoiceId: string): Promise<void> {
    await stripeSchreiben("finalizeInvoice", `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}/finalize`, { auto_advance: "false" });
  },

  async payInvoice(invoiceId: string, paymentMethodId: string): Promise<void> {
    await stripeJson("payInvoice", `${INVOICES_PATH}/${encodeURIComponent(invoiceId)}/pay`, {
      method: "POST",
      body: new URLSearchParams({ payment_method: paymentMethodId, off_session: "false" }),
      fristMs: STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS,
    });
  },

  async confirmPayment({ zahlung, zahlungsmittel }: UnbestaetigteZahlung): Promise<void> {
    await stripeJson("confirmPayment", `${PAYMENT_INTENTS_PATH}/${encodeURIComponent(zahlung)}/confirm`, {
      method: "POST",
      body: new URLSearchParams({ payment_method: zahlungsmittel, return_url: `${konfiguration().server.publicUrl}${APP_PATH}` }),
      fristMs: STRIPE_ZAHLUNG_SCHREIBEN_FRIST_MS,
    });
  },

  async changeSubscriptionPlan({ abo, posten, preis, gutschrift, prorationDate }: Tarifwechsel & { gutschrift: Gutschrift; prorationDate: number }): Promise<void> {
    await stripeJson("changeSubscriptionPlan", `${SUBSCRIPTIONS_PATH}/${encodeURIComponent(abo)}`, {
      method: "POST",
      body: new URLSearchParams({
        "items[0][id]": posten,
        "items[0][price]": preis,
        billing_cycle_anchor: "now",
        proration_behavior: "none",
        payment_behavior: "pending_if_incomplete",
        ...(gutschrift.cents > 0 && {
          "add_invoice_items[0][price_data][product]": gutschrift.produkt,
          "add_invoice_items[0][price_data][currency]": gutschrift.waehrung,
          "add_invoice_items[0][price_data][unit_amount]": String(-gutschrift.cents),
          "add_invoice_items[0][price_data][tax_behavior]": "inclusive",
          "add_invoice_items[0][quantity]": "1",
          "add_invoice_items[0][discountable]": "false",
        }),
      }),
      kopfzeilen: { "Idempotency-Key": `tarifwechsel:${abo}:${preis}:${String(prorationDate)}:${String(gutschrift.cents)}` },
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
});
