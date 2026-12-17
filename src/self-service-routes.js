import { Router } from "express";
import { z } from "zod";
import { pruefeAbfrage, pruefeKoerper } from "./utils/eingabe-pruefen.ts";
import { createRateLimiter, createSameOriginGuard } from "./middleware.ts";
import { config } from "./config.ts";
import { anteiligesLimit } from "./utils/rate-limit-anteil.ts";
import { promptLineRejection } from "./routes/_validation.ts";
import { selfServicePatch, hasCardOnFile, lockedSelfServiceKeys } from "./self-service.js";
import { greetingTemplatesFor } from "./i18n/greeting-catalog.ts";
import { PERSONA_STYLE_IDS, localeFor } from "./i18n/locales.ts";
import { bindCardFromSession, startCheckoutWithStaleCustomerHeal } from "./billing/card-setup.ts";
import { requirePublicUrl } from "./billing/payment-gate.ts";
import {
  createTenantSubscription,
  priceIdForPlan,
  hasActiveSubscription,
  checkoutSessionIdempotencyKey,
  seitenSprache,
  widerrufBeginnVersion,
} from "./billing/subscribe.ts";
import { aboAbgleichen } from "./billing/abo-abgleich.ts";
import { profileAuditDetail } from "./billing/activation.ts";
import { KUNDENZUSTAND } from "./begriffe/abrechnung.ts";
import { provisionAuditDetail } from "./billing/provision-outcome.ts";
import { sendeAboBestaetigung } from "./billing/abo-bestaetigung-mail.ts";
import { attemptCancellationMailConfirm } from "./billing/cancellation-mail.ts";
import { setSubscriptionCancellation } from "./billing/subscription-cancellation.ts";
import {
  PROVISION_RETRY_OUTCOME,
  resolveAutoProvisionRetry,
  retriggerFailedProvisioning,
} from "./billing/provision-retry.ts";
import { tenantGeoImZustand as tenantGeo } from "./store.js";
import { holdAmountForCountry } from "./telephony/provisioning-geo.ts";
import {
  activeNumberFor,
  kauflandFuer,
  NUMBER_DISPLAY_STATUS,
  numberStatusFor,
  publicCall,
  speicherBereiche,
  upcomingCalendar,
} from "./store.js";
import { isKnownPlanSlug } from "./plans.ts";
import { tenantQuotaView } from "./billing/meter.js";
import { statuszeileAusKopie } from "./billing/statuszeile.ts";
import { CHECKOUT_RETURN, PORTAL_RETURN, subscriptionReturnPath } from "./portal-paths.js";
import {
  planAddNewsletterRecipient,
  newNewsletterTokens,
  hashNewsletterToken,
  normalizeEmail,
  publicNewsletterRecipients,
  renderNewsletterPage,
} from "./newsletter-recipients.ts";
import { newsletterConfirmUrl } from "./begriffe/newsletter-links.ts";
import { hashEmail } from "./util.ts";
import { ok } from "./utils/ergebnis.ts";
import {
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_SEE_OTHER,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
} from "./utils/http.ts";
import { jetztDatum, jetztMs } from "./utils/zeitquelle.ts";

const NEXT_SETUP_CHECKOUT = "setup-checkout";

const NUMBER_SETUP_REASON = Object.freeze({
  PAYMENT_METHOD: "payment_method_unsuitable",
  RETRY_PENDING: "retry_pending",
  MANUAL: "manual_review",
});

const REASON_JE_AUSGANG = Object.freeze({
  [PROVISION_RETRY_OUTCOME.PAYMENT_METHOD_UNSUITABLE]: NUMBER_SETUP_REASON.PAYMENT_METHOD,
  [PROVISION_RETRY_OUTCOME.RETRY]: NUMBER_SETUP_REASON.RETRY_PENDING,
  [PROVISION_RETRY_OUTCOME.THROTTLED]: NUMBER_SETUP_REASON.RETRY_PENDING,
});

function numberSetupReason(state, { tenantId, numberStatus, maxAttempts }) {
  if (numberStatus !== NUMBER_DISPLAY_STATUS.FAILED) return "";
  const { outcome } = resolveAutoProvisionRetry(state, { tenantId, maxAttempts });
  return REASON_JE_AUSGANG[outcome] || NUMBER_SETUP_REASON.MANUAL;
}

function agentView(state, { tenantId, ownerName, maxAttempts }) {
  const numberStatus = numberStatusFor(state, tenantId);
  return {
    number: activeNumberFor(state, tenantId),
    owner: ownerName,
    numberStatus,
    numberStatusReason: numberSetupReason(state, { tenantId, numberStatus, maxAttempts }),
  };
}

function maskPrivateNumber(e164) {
  if (!e164) return null;
  return `${e164.slice(0, 3)}…${e164.slice(-4)}`;
}

async function statuszeileFuer({ bereiche, config, store }, tenant, sprache) {
  const state = store.load();
  return statuszeileAusKopie({
    sprache,
    abo: await bereiche.konto.tenantSubscription(tenant),
    agent: { number: activeNumberFor(state, tenant), numberStatus: numberStatusFor(state, tenant) },
    quota: tenantQuotaView(store, tenant, config.billing.minutenJeTarif),
  });
}

async function paymentView({ bereiche, config, store }, { tenant, sprache }) {
  const { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand } = await bereiche.konto.tenantSubscription(tenant);
  return {
    statusLine: await statuszeileFuer({ bereiche, config, store }, tenant, sprache),
    hasCard: hasCardOnFile(await bereiche.konto.tenantStripe(tenant)),
    subscription: { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand },
    quota: tenantQuotaView(store, tenant, config.billing.minutenJeTarif),
  };
}

function setupFeeForHomeCountry(config, homeCountry) {
  const country = kauflandFuer(homeCountry);
  return holdAmountForCountry(country, config.billing.numberSetupFeeCents);
}

function numberSetupFeeCentsFor(s, config, tenant) {
  return setupFeeForHomeCountry(config, tenantGeo(s, tenant).country);
}

async function numberSetupFeeCentsOf(bereiche, config, tenant) {
  return setupFeeForHomeCountry(config, (await bereiche.mandantProfil.tenantGeo(tenant)).country);
}

function returnSuccessUrl(publicUrl, planSlug) {
  const base = `${publicUrl}/api/self-service/billing/return?session_id={CHECKOUT_SESSION_ID}`;
  return planSlug ? `${base}&plan=${planSlug}` : base;
}

function createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, widerrufBeginn, locale }) {
  const successUrl = returnSuccessUrl(config.server.publicUrl, planSlug);
  const cancelUrl = `${config.server.publicUrl}${CHECKOUT_RETURN.CARD_CANCELED}`;
  if (!planSlug)
    return billing.createSetupCheckoutSession({ tenantRef: tenant, customerId, successUrl, cancelUrl, locale });
  return billing.createSubscriptionCheckoutSession({
    tenantRef: tenant,
    customerId,
    priceId,
    planSlug,
    successUrl,
    cancelUrl,
    idempotencyKey: checkoutSessionIdempotencyKey({
      tenant,
      planSlug,
      priceId,
      customerId,
      widerrufBeginnAt: widerrufBeginn.at,
    }),
    widerrufBeginn,
    locale,
  });
}

async function checkoutVoraussetzungen({ store, bereiche, config, tenant, planSlug, zugestimmt, locale }) {
  if (!planSlug) return { priceId: null, widerrufBeginn: undefined };
  const priceId = priceIdForPlan(planSlug, config);
  if (!priceId) return { fehler: { status: HTTP_SERVER_ERROR, error: "plan_unconfigured" } };
  if (hasActiveSubscription(store, tenant)) return { fehler: { status: HTTP_CONFLICT, error: "already_subscribed" } };
  if (!zugestimmt) return { fehler: { status: HTTP_BAD_REQUEST, error: "consent_required" } };
  const { beginn } = await bereiche.widerruf.erfassen(tenant, {
    nowMs: jetztMs(),
    version: widerrufBeginnVersion(locale),
  });
  return { priceId, widerrufBeginn: beginn };
}

async function subscribeAndActivate({ store, billing, config, tenant, planSlug, abgleichen }) {
  const result = await createTenantSubscription({ store, billing, config, tenant, planSlug });
  if (!result.ok) return result;
  const { aktivierung } = await abgleichen();
  return ok({ ...result.wert, profile: aktivierung?.profile, provisioned: aktivierung?.provisioned });
}

function asyncBilling(fn, onError) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      console.error(`self-service billing route failed: ${err.message}`);
      if (!res.headersSent) onError(res);
    }
  };
}

const billingUnavailable = (res) => res.status(HTTP_BAD_GATEWAY).json({ error: "billing_unavailable" });

async function schreibeGeaenderteTarifDecke(store, tenant, aboGeaendert) {
  if (aboGeaendert) await store.tarifDeckeSchreiben?.(tenant);
}

async function finishCardOnlyReturn({ store, provision, config, audit, req, tenant }) {
  const { outcome } = await retriggerFailedProvisioning({
    store,
    provision,
    tenantId: tenant,
    maxAttempts: config.provisioning.provisioningRetryMaxAttempts,
  });
  audit("self_service_card_saved", req, `tenant=${tenant} wiederanlauf=${outcome}`);
}

const ZUSTAND_ABFRAGE = z.object({ sprache: z.string().catch("") });
const TOKEN_ABFRAGE = z.object({ token: z.string().catch(""), sprache: z.unknown() });
const PLAN_TEXT = z.string().refine(isKnownPlanSlug);
const BEKANNTER_PLAN = PLAN_TEXT.nullable().catch(null);
const RUECKKEHR_ABFRAGE = z.object({ session_id: z.string().min(1), plan: BEKANNTER_PLAN });
const PORTAL_ZIEL_KUENDIGEN = "kuendigen";
const PORTAL_ABFRAGE = z.object({ ziel: z.literal(PORTAL_ZIEL_KUENDIGEN).optional() });
const koerperMit = (felder) => z.object(felder).catch({});
const PRIVATE_NUMBER_KOERPER = koerperMit({ privateNumber: z.unknown() });
const CONSENT_KOERPER = koerperMit({ consent: z.unknown() });
const EMAIL_KOERPER = koerperMit({ email: z.unknown() });
const EMPFAENGER_KOERPER = koerperMit({ email: z.unknown(), sprache: z.unknown() });
const KUENDIGUNG_KOERPER = koerperMit({ sprache: z.unknown() });
const ABO_KOERPER = koerperMit({ plan: z.unknown() });
const CHECKOUT_KOERPER = koerperMit({
  plan: BEKANNTER_PLAN,
  widerrufBeginn: z.boolean().catch(false),
  sprache: z.unknown(),
});
const AGENT_NAME_KOERPER = koerperMit({ agentName: z.unknown() });

async function setzePrivateNummer({ bereiche, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  const { privateNumber } = pruefeKoerper(res, { schema: PRIVATE_NUMBER_KOERPER }, req.body);
  try {
    await bereiche.konto.setPrivateNumber(tenant, privateNumber);
  } catch {
    audit("self_service_private_number", req, "outcome=rejected");
    return res.status(HTTP_BAD_REQUEST).json({ error: "invalid_private_number" });
  }
  const stored = (await bereiche.konto.tenantPrivateNumber(tenant)) != null;
  audit("self_service_private_number", req, `outcome=${stored ? "set" : "cleared"}`);
  res.json({ ok: true, hasPrivateNumber: stored });
}

async function zeigeBillingStatus({ bereiche, config, store }, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const tenant = req.tenant.tenantId;
  res.json({
    statusLine: await statuszeileFuer({ bereiche, config, store }, tenant, abfrage.sprache),
    hasCard: hasCardOnFile(await bereiche.konto.tenantStripe(tenant)),
    planSlug: (await bereiche.konto.tenantSubscription(tenant)).planSlug,
    status: req.tenant.status,
    numberSetupFeeCents: await numberSetupFeeCentsOf(bereiche, config, tenant),
    currency: config.billing.paymentCurrency,
  });
}

async function kuendbaresAbo(bereiche, tenant) {
  const { subscriptionId, zustand, cancelAtPeriodEnd } = await bereiche.konto.tenantSubscription(tenant);
  const laeuft = zustand === KUNDENZUSTAND.AKTIV || zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return laeuft && !cancelAtPeriodEnd ? subscriptionId : null;
}

async function oeffneKundenportal({ bereiche, billing, config }, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: PORTAL_ABFRAGE }, req.query);
  if (!abfrage || !requirePublicUrl(res, config)) return;
  const tenant = req.tenant.tenantId;
  const { customerId } = await bereiche.konto.tenantStripe(tenant);
  if (!customerId) return res.status(HTTP_CONFLICT).json({ error: "no_customer" });
  const session = await billing.createPortalSession({
    customerId,
    returnUrl: `${config.server.publicUrl.replace(/\/$/, "")}${PORTAL_RETURN}`,
    kuendigenAbo: abfrage.ziel === PORTAL_ZIEL_KUENDIGEN ? await kuendbaresAbo(bereiche, tenant) : null,
  });
  res.redirect(HTTP_SEE_OTHER, session.url);
}

export function makeSelfServiceRoutes({
  store,
  webAuthMw,
  webAuthPendingMw,
  audit,
  config,
  billing,
  accounts,
  provision,
  auditStore = { record: async () => {} },
  mailer = null,
  sessions = { invalidateByTenant: async () => {} },
  numberProvisioner = null,
  sipRegistrar,
}) {
  const router = Router();
  const bereiche = speicherBereiche(store);
  const abgleichDienste = (req) => ({
    store, billing, config, accounts, sessions, provision, numberProvisioner, auditStore, sipRegistrar, audit, req, deckeSchreibtAufrufer: true,
  });

  router.get("/api/self-service/state", webAuthMw, async (req, res, next) => {
    const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
    if (!abfrage) return;
    const tenant = req.tenant.tenantId;
    await store.einstellungenNachladen?.(tenant);
    let data;
    try {
      data = await bereiche.konto.exportTenantDataGelesen(tenant);
    } catch (err) {
      return next(err);
    }
    const ctx = await bereiche.mandant.tenantContext(tenant);
    const agentState = store.load();
    const language = localeFor(abfrage.sprache).language;
    let accountEmail = null;
    if (accounts) {
      try {
        const account = await accounts.accountByTenant(tenant);
        accountEmail = account?.email ?? null;
      } catch (e) {
        console.error("[self-service] accountEmail lookup:", e.message);
      }
    }
    res.json({
      settings: ctx.settings,
      language,
      formatLocale: localeFor(language).dateLocale,
      greetingTemplates: greetingTemplatesFor(language),
      personaStyleIds: PERSONA_STYLE_IDS,
      privateNumber: maskPrivateNumber(await bereiche.konto.tenantPrivateNumber(tenant)),
      newsletter: await bereiche.newsletter.tenantNewsletterConsent(tenant),
      accountEmail,
      newsletterRecipients: publicNewsletterRecipients(await bereiche.newsletter.tenantNewsletterRecipients(tenant)),
      ...(await paymentView({ bereiche, config, store }, { tenant, sprache: language })),
      numberSetupFeeCents: numberSetupFeeCentsFor(agentState, config, tenant),
      currency: config.billing.paymentCurrency,
      calls: data.calls.map(publicCall),
      actionItems: data.actionItems,
      notifications: data.notifications,
      calendar: await upcomingCalendar(store, tenant),
      agent: agentView(agentState, {
        tenantId: tenant,
        ownerName: ctx.ownerName,
        maxAttempts: config.provisioning.provisioningRetryMaxAttempts,
      }),
    });
  });

  router.post("/api/self-service/settings", webAuthMw, async (req, res) => {
    const tenant = req.tenant.tenantId;
    const locked = lockedSelfServiceKeys(req.body);
    if (locked.length) {
      audit("self_service_settings_denied", req, `locked=${locked.join(",")}`);
      return res.status(HTTP_CONFLICT).json({ error: "country_change_unsupported", remedy: "contact_support" });
    }
    await store.einstellungenNachladen?.(tenant);
    const current = (await bereiche.mandant.tenantContext(tenant)).settings;
    const { clean, rejected } = selfServicePatch(req.body || {}, current);
    const ergebnis = await bereiche.einstellungen.updateSettings(tenant, clean);
    const { settings, changed } = ergebnis;
    if ((await ergebnis.geschrieben) === false) {
      return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "settings_not_saved" });
    }
    audit(
      "self_service_settings",
      req,
      `keys=${changed.join(",") || "-"} rejected=${rejected.join(",") || "-"}`,
    );
    res.json(settings);
  });

  router.post("/api/self-service/private-number", webAuthMw, (req, res, next) => {
    setzePrivateNummer({ bereiche, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/newsletter-consent", webAuthMw, async (req, res) => {
    const tenant = req.tenant.tenantId;
    const { consent } = pruefeKoerper(res, { schema: CONSENT_KOERPER }, req.body);
    try {
      await bereiche.newsletter.setNewsletterConsent(tenant, consent);
    } catch {
      audit("self_service_newsletter_consent", req, "outcome=rejected");
      return res.status(HTTP_BAD_REQUEST).json({ error: "invalid_newsletter_consent" });
    }
    try {
      await auditStore.record({
        actorSub: req.tenant.sub,
        tenantId: tenant,
        action: consent
          ? "self_service_newsletter_consent_granted"
          : "self_service_newsletter_consent_revoked",
      });
    } catch (err) {
      console.error(`self-service newsletter-consent audit write failed: ${err.message}`);
    }
    audit("self_service_newsletter_consent", req, `outcome=${consent ? "granted" : "revoked"}`);
    res.json({ ok: true, newsletterConsent: consent });
  });

  router.post("/api/self-service/newsletter-recipients", webAuthMw, async (req, res) => {
    const tenant = req.tenant.tenantId;
    const { email: rawEmail, sprache: spracheAngabe } = pruefeKoerper(res, { schema: EMPFAENGER_KOERPER }, req.body);
    const sprache = seitenSprache(spracheAngabe);
    let accountEmail = null;
    if (accounts) {
      try {
        const account = await accounts.accountByTenant(tenant);
        accountEmail = account?.email ?? null;
      } catch (e) {
        console.error("[self-service] newsletter-recipients accountEmail lookup:", e.message);
      }
    }
    const plan = planAddNewsletterRecipient({ store, tenantId: tenant, rawEmail, accountEmail });
    if (!plan.ok) {
      audit("self_service_newsletter_recipient_add", req, `outcome=rejected reason=${plan.fehler}`);
      return res.status(HTTP_BAD_REQUEST).json({ error: plan.fehler });
    }
    const tokens = newNewsletterTokens();
    store.addNewsletterRecipient(tenant, {
      email: plan.wert.email,
      tokenHash: tokens.tokenHash,
      tokenExpiresAt: tokens.tokenExpiresAt,
      unsubToken: tokens.unsubToken,
    });
    if (mailer) {
      try {
        const ownerName = (await bereiche.mandant.tenantContext(tenant)).ownerName;
        const t = localeFor(sprache).newsletter;
        const confirmUrl = newsletterConfirmUrl(config.server.publicUrl, tokens.confirmToken, sprache);
        await mailer.sendMail({
          to: plan.wert.email,
          subject: t.confirmMailSubject,
          text: t.confirmMailText(ownerName, confirmUrl),
        });
      } catch (e) {
        console.error("[newsletter-confirm-mail]", e.message);
      }
    }
    try {
      await auditStore.record({
        actorSub: req.tenant.sub,
        tenantId: tenant,
        action: "self_service_newsletter_recipient_added",
        detail: `email_fp=${hashEmail(plan.wert.email)}`,
      });
    } catch (err) {
      const art = err instanceof Error ? err.name : typeof err;
      console.error(`self-service newsletter-recipients audit write failed: art=${art}`);
    }
    audit("self_service_newsletter_recipient_add", req, "outcome=pending");
    res.json({ ok: true, status: "pending" });
  });

  router.delete("/api/self-service/newsletter-recipients", webAuthMw, async (req, res) => {
    const tenant = req.tenant.tenantId;
    const email = normalizeEmail(pruefeKoerper(res, { schema: EMAIL_KOERPER }, req.body).email);
    const changed = await bereiche.newsletter.removeNewsletterRecipient(tenant, email);
    try {
      await auditStore.record({
        actorSub: req.tenant.sub,
        tenantId: tenant,
        action: "self_service_newsletter_recipient_removed",
        detail: `email_fp=${hashEmail(email)} changed=${changed}`,
      });
    } catch (err) {
      console.error(`self-service newsletter-recipients audit write failed: ${err.message}`);
    }
    audit("self_service_newsletter_recipient_remove", req, `outcome=${changed ? "removed" : "not_found"}`);
    res.json({ ok: true, removed: changed });
  });

  async function newsletterBestaetigen(req, res) {
    const { token, sprache: spracheAngabe } = pruefeAbfrage(res, { schema: TOKEN_ABFRAGE }, req.query);
    const sprache = seitenSprache(spracheAngabe);
    const result = token
      ? await bereiche.newsletter.confirmNewsletterRecipientByToken(
          hashNewsletterToken(token),
          jetztDatum().toISOString(),
        )
      : null;
    const t = localeFor(sprache).newsletter;
    if (!result) {
      audit("newsletter_recipient_confirm_failed", req, "reason=invalid_or_expired");
      return res
        .status(HTTP_BAD_REQUEST)
        .type("html")
        .send(renderNewsletterPage({ title: t.invalidPageTitle, body: t.invalidPageBody, lang: sprache }));
    }
    auditStore
      .record({
        tenantId: result.tenantId,
        action: "newsletter_recipient_confirmed",
        detail: `email_fp=${hashEmail(result.email)}`,
      })
      .catch((err) => console.error(`newsletter confirm audit write failed: ${err.message}`));
    audit("newsletter_recipient_confirmed", req, `tenant=${result.tenantId}`);
    res
      .type("html")
      .send(renderNewsletterPage({ title: t.confirmedPageTitle, body: t.confirmedPageBody, lang: sprache }));
  }

  router.get("/newsletter/confirm", (req, res, next) => {
    newsletterBestaetigen(req, res).catch(next);
  });

  async function newsletterAbmelden(req, res) {
    const { token, sprache: spracheAngabe } = pruefeAbfrage(res, { schema: TOKEN_ABFRAGE }, req.query);
    const sprache = seitenSprache(spracheAngabe);
    const result = token ? await bereiche.newsletter.unsubscribeNewsletterRecipientByToken(token) : null;
    const t = localeFor(sprache).newsletter;
    if (!result) {
      audit("newsletter_recipient_unsubscribe_failed", req, "reason=invalid_or_already_removed");
      return res
        .status(HTTP_BAD_REQUEST)
        .type("html")
        .send(renderNewsletterPage({ title: t.invalidPageTitle, body: t.invalidPageBody, lang: sprache }));
    }
    auditStore
      .record({
        tenantId: result.tenantId,
        action: "newsletter_recipient_unsubscribed",
        detail: `email_fp=${hashEmail(result.email)}`,
      })
      .catch((err) => console.error(`newsletter unsubscribe audit write failed: ${err.message}`));
    audit("newsletter_recipient_unsubscribed", req, `tenant=${result.tenantId}`);
    res
      .type("html")
      .send(
        renderNewsletterPage({ title: t.unsubscribedPageTitle, body: t.unsubscribedPageBody, lang: sprache }),
      );
  }

  router.get("/newsletter/unsubscribe", (req, res, next) => {
    newsletterAbmelden(req, res).catch(next);
  });

  router.get("/api/self-service/billing/status", webAuthPendingMw, (req, res, next) => {
    zeigeBillingStatus({ bereiche, config, store }, req, res).catch(next);
  });

  router.get(
    "/api/self-service/billing/portal",
    webAuthPendingMw,
    asyncBilling((req, res) => oeffneKundenportal({ bereiche, billing, config }, req, res), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/setup-checkout",
    webAuthPendingMw,
    asyncBilling(
      async (req, res) => {
        if (!requirePublicUrl(res, config)) return;
        const tenant = req.tenant.tenantId;
        const { plan: planSlug, widerrufBeginn: zugestimmt, sprache } = pruefeKoerper(res, { schema: CHECKOUT_KOERPER }, req.body);
        const locale = seitenSprache(sprache);
        const voraussetzungen = await checkoutVoraussetzungen({ store, bereiche, config, tenant, planSlug, zugestimmt, locale });
        if (voraussetzungen.fehler) return res.status(voraussetzungen.fehler.status).json({ error: voraussetzungen.fehler.error });
        const { priceId, widerrufBeginn } = voraussetzungen;
        const { session, healed } = await startCheckoutWithStaleCustomerHeal(
          { store, billing, tenant, retryDelayMs: config.billing.stripeCustomerRetryDelayMs },
          (customerId) =>
            createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, widerrufBeginn, locale }),
        );
        if (healed) audit("stripe_customer_self_heal", req, `tenant=${tenant}`);
        audit(
          "self_service_setup_checkout",
          req,
          `tenant=${tenant}${planSlug ? ` plan=${planSlug} mode=subscription` : ""}`,
        );
        res.json({ url: session.url });
      },
      billingUnavailable,
    ),
  );

  router.get(
    "/api/self-service/billing/return",
    webAuthPendingMw,
    asyncBilling(
      async (req, res) => {
        const tenant = req.tenant.tenantId;
        const abfrage = pruefeAbfrage(res, { schema: RUECKKEHR_ABFRAGE, meldung: "session_id_required" }, req.query);
        if (abfrage === undefined) return;
        const sessionId = abfrage.session_id;

        const carriedPlan = abfrage.plan;
        if (!carriedPlan) {
          const { ok } = await bindCardFromSession({ store, billing, tenant, sessionId });
          if (!ok) {
            audit("self_service_card_mismatch", req, `tenant=${tenant}`);
            return res.status(HTTP_FORBIDDEN).json({ error: "customer_mismatch" });
          }
          await finishCardOnlyReturn({ store, provision, config, audit, req, tenant });
          return res.redirect(CHECKOUT_RETURN.CARD_OK);
        }

        const abgleich = await aboAbgleichen({ tenant, deps: abgleichDienste(req) });
        const aktiv = abgleich.ergebnis === KUNDENZUSTAND.AKTIV;
        audit(
          "self_service_subscribe",
          req,
          `tenant=${tenant} plan=${carriedPlan} outcome=${aktiv ? "ok" : (abgleich.ergebnis ?? "stripe_error")}` +
            (aktiv ? ` ${profileAuditDetail(abgleich.aktivierung.profile)} ${provisionAuditDetail(abgleich.aktivierung.provisioned)}` : ""),
        );
        if (!aktiv) return res.redirect(CHECKOUT_RETURN.SUB_FAILED);
        await sendeAboBestaetigung({ store, mailer, accounts, config, auditStore, tenantId: tenant });
        await schreibeGeaenderteTarifDecke(store, tenant, true);
        res.redirect(subscriptionReturnPath({ ok: true }));
      },
      (res) => res.redirect(CHECKOUT_RETURN.CARD_ERROR),
    ),
  );

  router.post(
    "/api/self-service/billing/subscribe",
    webAuthPendingMw,
    asyncBilling(
      async (req, res) => {
        const tenant = req.tenant.tenantId;
        const { plan: planSlug } = pruefeKoerper(res, { schema: ABO_KOERPER }, req.body);
        const result = await subscribeAndActivate({
          store, billing, config, tenant, planSlug, abgleichen: () => aboAbgleichen({ tenant, deps: abgleichDienste(req) }),
        });
        if (!result.ok) {
          audit("self_service_subscribe_rejected", req, `tenant=${tenant} reason=${result.fehler}`);
          const { status, body } = subscribeReject(result.fehler, planSlug);
          return res.status(status).json(body);
        }
        audit(
          "self_service_subscribe",
          req,
          `tenant=${tenant} plan=${planSlug} ${profileAuditDetail(result.wert.profile)} ${provisionAuditDetail(result.wert.provisioned)}`,
        );
        await store.tarifDeckeSchreiben?.(tenant);
        res.json({ plan: result.wert.planSlug, currentPeriodEnd: result.wert.currentPeriodEnd });
      },
      billingUnavailable,
    ),
  );

  router.post(
    "/api/self-service/billing/cancel",
    webAuthMw,
    asyncBilling(
      async (req, res) => {
        const tenant = req.tenant.tenantId;
        const sprache = seitenSprache(pruefeKoerper(res, { schema: KUENDIGUNG_KOERPER }, req.body).sprache);
        const result = await setSubscriptionCancellation({ store, billing, tenant, cancel: true });
        if (!result.ok) {
          audit("self_service_cancel_rejected", req, `tenant=${tenant} reason=${result.fehler}`);
          return res.status(HTTP_CONFLICT).json({ error: result.fehler });
        }
        if (!result.wert.alreadyApplied) {
          await auditStore.record({
            actorSub: req.tenant.sub,
            tenantId: tenant,
            action: "self_service_cancel_scheduled",
            detail: `current_period_end=${result.wert.currentPeriodEnd ?? "unknown"}`,
          });
          try {
            store.setCancellationMailPending(tenant, {
              pending: true,
              receivedAt: jetztDatum().toISOString(),
              sprache,
            });
            await attemptCancellationMailConfirm({
              store,
              mailer,
              accounts,
              config,
              auditStore,
              tenantId: tenant,
            });
          } catch (e) {
            const fehlerart = e instanceof Error ? e.name : typeof e;
            console.error(`[cancellation-mail] Ausloesen fehlgeschlagen tenant=${tenant}: ${fehlerart}`);
          }
        }
        audit(
          "self_service_cancel",
          req,
          `tenant=${tenant} already_applied=${result.wert.alreadyApplied}`,
        );
        await schreibeGeaenderteTarifDecke(store, tenant, !result.wert.alreadyApplied);
        res.json({ cancelAtPeriodEnd: true, currentPeriodEnd: result.wert.currentPeriodEnd });
      },
      billingUnavailable,
    ),
  );

  router.post(
    "/api/self-service/billing/resume",
    webAuthMw,
    asyncBilling(
      async (req, res) => {
        const tenant = req.tenant.tenantId;
        const result = await setSubscriptionCancellation({ store, billing, tenant, cancel: false });
        if (!result.ok) {
          audit("self_service_resume_rejected", req, `tenant=${tenant} reason=${result.fehler}`);
          return res.status(HTTP_CONFLICT).json({ error: result.fehler });
        }
        if (!result.wert.alreadyApplied) {
          await auditStore.record({
            actorSub: req.tenant.sub,
            tenantId: tenant,
            action: "self_service_cancel_resumed",
            detail: `current_period_end=${result.wert.currentPeriodEnd ?? "unknown"}`,
          });
        }
        audit(
          "self_service_resume",
          req,
          `tenant=${tenant} already_applied=${result.wert.alreadyApplied}`,
        );
        await schreibeGeaenderteTarifDecke(store, tenant, !result.wert.alreadyApplied);
        res.json({ cancelAtPeriodEnd: false, currentPeriodEnd: result.wert.currentPeriodEnd });
      },
      billingUnavailable,
    ),
  );

  return router;
}

export function mountSelfServiceRoutes(deps) {
  const guarded = Router();
  const begrenzer = createRateLimiter(
    anteiligesLimit(config.safety.rateLimitPerMin, config.safety.serverInstanzen),
  );
  guarded.use(
    "/api/self-service",
    begrenzer,
    createSameOriginGuard({ enforce: deps.config.safety.csrfEnforce }),
  );
  guarded.use("/api/self-service/settings", rejectInvalidAgentName(deps.audit));
  guarded.use(makeSelfServiceRoutes(deps));
  return guarded;
}

function rejectInvalidAgentName(audit) {
  return function agentNameLimitMiddleware(req, res, next) {
    const rejection = promptLineRejection(
      "agentName",
      pruefeKoerper(res, { schema: AGENT_NAME_KOERPER }, req.body).agentName,
    );
    if (!rejection) return next();
    audit("self_service_settings_denied", req, `field=agentName reason=${rejection}`);
    res.status(HTTP_BAD_REQUEST).json({ error: "invalid_agent_name", reason: rejection });
  };
}

function subscribeReject(reason, planSlug) {
  if (reason === "no_card")
    return { status: HTTP_CONFLICT, body: { error: reason, next: NEXT_SETUP_CHECKOUT, plan: planSlug } };
  if (reason === "already_subscribed") return { status: HTTP_CONFLICT, body: { error: reason } };
  if (reason === "plan_unconfigured") return { status: HTTP_SERVER_ERROR, body: { error: reason } };
  return { status: HTTP_BAD_REQUEST, body: { error: reason } };
}
