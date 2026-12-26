import { Router } from "express";
import { z } from "zod";
import { pruefeAbfrage, pruefeKoerper } from "../../utils/eingabe-pruefen.ts";
import { createRateLimiter, createSameOriginGuard } from "../../middleware.ts";
import { config } from "../../config.ts";
import { anteiligesLimit } from "../../utils/rate-limit-anteil.ts";
import { promptLineRejection } from "../../routes/_validation.ts";
import { selfServicePatch, lockedSelfServiceKeys } from "../self-service.js";
import { greetingTemplatesFor } from "../../i18n/greeting-catalog.ts";
import { PERSONA_STYLE_IDS, localeFor } from "../../i18n/locales.ts";
import {
  ABGLEICH_ERGEBNIS,
  neueCheckoutSitzung,
  requirePublicUrl,
  proWechselFuer,
  priceIdForPlan,
  hasActiveSubscription,
  seitenSprache,
  aboAbgleichen,
  machUngueltig,
  profileAuditDetail,
  provisionAuditDetail,
  tenantQuotaView,
  statuszeileAusKopie,
  hasCardOnFile,
  laeuftEinAbo,
} from "../../billing/eingang.ts";
import {
  cookieAttrs,
  KAUF_COOKIE,
  LOGIN_ROUTE,
  normalizeEmail,
  readSignedCookie,
  resolveWebSession,
  setzeSitzungsCookie,
  signValue,
  webAuthOderBesucher,
} from "../web-auth.js";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";
import { makeAboVerwaltenRoutes } from "./abo-verwalten.ts";
import { KAUF_OHNE_KONTO_MERKMAL, KUNDENZUSTAND } from "../../begriffe/abrechnung.ts";
import { widerrufZustimmung } from "../../i18n/widerruf-zustimmung-text.ts";
import { jetztDatum } from "../../utils/zeitquelle.ts";
import { nummerStatusText } from "../../i18n/nummer-status-text.ts";
import {
  publicCall,
  speicherBereiche,
  upcomingCalendar,
} from "../../store.js";
import { EINRICHTUNG_RUFNUMMER, isKnownPlanSlug } from "../../begriffe/plans.ts";
import { kauflaender } from "../../begriffe/rufnummern.ts";
import { CHECKOUT_RETURN, PORTAL_RETURN, rueckkehrZiel } from "../portal-paths.js";
import {
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_SEE_OTHER,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
} from "../../utils/http.ts";
import { MS_PER_MINUTE } from "../../utils/timer.ts";

function agentView({ number, numberStatus, numberCountry }, { ownerName, sprache }) {
  return {
    number,
    owner: ownerName,
    numberStatus,
    numberStatusText: nummerStatusText(sprache, numberStatus),
    numberCountry,
  };
}

const MASKE_VORNE = 3;
const MASKE_HINTEN = 4;

function maskPrivateNumber(e164) {
  if (!e164) return null;
  return `${e164.slice(0, MASKE_VORNE)}…${e164.slice(-MASKE_HINTEN)}`;
}

async function statuszeileFuer({ bereiche, config, store }, tenant, sprache) {
  return statuszeileAusKopie({
    sprache,
    abo: await bereiche.konto.tenantSubscription(tenant),
    agent: await bereiche.nummern.nummernsicht(tenant),
    quota: await tenantQuotaView(store, tenant, config.billing.minutenJeTarif),
  });
}

async function paymentView({ bereiche, config, store }, { tenant, sprache }) {
  const { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand } = await bereiche.konto.tenantSubscription(tenant);
  return {
    statusLine: await statuszeileFuer({ bereiche, config, store }, tenant, sprache),
    hasCard: hasCardOnFile(await bereiche.konto.tenantStripe(tenant)),
    subscription: { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand },
    quota: await tenantQuotaView(store, tenant, config.billing.minutenJeTarif),
  };
}

const rueckkehrUrl = (publicUrl, sessionId) => `${publicUrl}/api/self-service/billing/return?session_id=${sessionId}`;

function returnSuccessUrl(publicUrl, planSlug) {
  return `${rueckkehrUrl(publicUrl, "{CHECKOUT_SESSION_ID}")}&plan=${planSlug}`;
}

function seitenOberflaeche(config, planSlug) {
  return {
    art: "seite",
    successUrl: returnSuccessUrl(config.server.publicUrl, planSlug),
    cancelUrl: `${config.server.publicUrl}${CHECKOUT_RETURN.CARD_CANCELED}`,
  };
}

function createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, locale, oberflaeche }) {
  return billing.createSubscriptionCheckoutSession({
    tenantRef: tenant,
    customerId,
    priceId,
    planSlug,
    oberflaeche: oberflaeche ?? seitenOberflaeche(config, planSlug),
    einrichtungPriceId: config.billing.stripeNumberSetupPriceId,
    locale,
  });
}

function checkoutVoraussetzungen({ config, planSlug }) {
  const priceId = priceIdForPlan(planSlug, config);
  if (!priceId) return { fehler: { status: HTTP_SERVER_ERROR, error: "plan_unconfigured" } };
  if (!config.billing.stripeNumberSetupPriceId) return { fehler: { status: HTTP_SERVER_ERROR, error: "setup_price_unconfigured" } };
  return { priceId };
}

const ZUSTAND_ABFRAGE = z.object({ sprache: z.string().catch("") });
const PLAN_TEXT = z.string().refine(isKnownPlanSlug);
const BEKANNTER_PLAN = PLAN_TEXT.nullable().catch(null);
const RUECKKEHR_ABFRAGE = z.object({ session_id: z.string().min(1), plan: BEKANNTER_PLAN });
const PORTAL_ZIEL_KUENDIGEN = "kuendigen";
const PORTAL_ZIEL_PRO = "pro";
const PORTAL_ABFRAGE = z.object({ ziel: z.enum([PORTAL_ZIEL_KUENDIGEN, PORTAL_ZIEL_PRO]).optional() });
const koerperMit = (felder) => z.object(felder).catch({});
const PRIVATE_NUMBER_KOERPER = koerperMit({ privateNumber: z.unknown() });
const CHECKOUT_KOERPER = koerperMit({ plan: BEKANNTER_PLAN, sprache: z.unknown() });
const BEREIT_KOERPER = koerperMit({
  kasse: z.unknown(),
  email: z.unknown(),
  sprache: z.unknown(),
  zustimmung: z.object({ fassung: z.string() }).nullable().catch(null),
});
const KAEUFER_EMAIL = z.string().transform(normalizeEmail).pipe(z.string().email());
const KONTO_EMAIL_KOERPER = koerperMit({ email: z.unknown() });
const AGENT_NAME_KOERPER = koerperMit({ agentName: z.unknown() });

async function setzePrivateNummer({ bereiche, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  const { privateNumber } = pruefeKoerper(res, { schema: PRIVATE_NUMBER_KOERPER }, req.body);
  let stored;
  try {
    stored = (await bereiche.konto.setPrivateNumber(tenant, privateNumber)) != null;
  } catch (err) {
    if (err?.pruefung !== true) {
      console.error("[self-service] eigene Nummer nicht gespeichert:", err?.message);
      audit("self_service_private_number", req, "outcome=not_saved");
      return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
    }
    audit("self_service_private_number", req, "outcome=rejected");
    return res.status(HTTP_BAD_REQUEST).json({ error: "invalid_private_number" });
  }
  audit("self_service_private_number", req, `outcome=${stored ? "set" : "cleared"}`);
  res.json({ ok: true, hasPrivateNumber: stored });
}

async function berichtigeEmail({ bereiche, emailBerichtigen, audit }, req, res) {
  const email = KAEUFER_EMAIL.safeParse(pruefeKoerper(res, { schema: KONTO_EMAIL_KOERPER }, req.body).email);
  if (!email.success) return res.status(HTTP_BAD_REQUEST).json({ error: "email_invalid" });
  const { sub, tenantId } = req.tenant;
  try {
    const { customerId } = await bereiche.konto.tenantStripe(tenantId);
    const hindernis = await emailBerichtigen({ sub, tenantId, email: email.data, stripeKunde: customerId });
    audit("self_service_email", req, `tenant=${tenantId} outcome=${hindernis ?? "ok"}`);
    if (hindernis) return res.status(HTTP_CONFLICT).json({ error: hindernis });
    res.json({ email: email.data });
  } catch (fehler) {
    console.error("[self-service] E-Mail nicht berichtigt:", fehler.message);
    res.status(HTTP_BAD_GATEWAY).json({ error: "email_change_failed" });
  }
}

async function zeigeBillingStatus({ bereiche, config, store }, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const tenant = req.tenant.tenantId;
  const { planSlug, zustand } = await bereiche.konto.tenantSubscription(tenant);
  res.json({
    statusLine: await statuszeileFuer({ bereiche, config, store }, tenant, abfrage.sprache),
    hasCard: hasCardOnFile(await bereiche.konto.tenantStripe(tenant)),
    planSlug,
    zustand,
    status: req.tenant.status,
    numberSetupFeeCents: EINRICHTUNG_RUFNUMMER.amountCents,
    currency: config.billing.paymentCurrency,
  });
}

async function kuendbaresAbo(bereiche, tenant) {
  const { subscriptionId, zustand, cancelAtPeriodEnd } = await bereiche.konto.tenantSubscription(tenant);
  const laeuft = zustand === KUNDENZUSTAND.AKTIV || zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return laeuft && !cancelAtPeriodEnd ? subscriptionId : null;
}

async function portalAblauf({ bereiche, billing, config }, { ziel, tenant, customerId }) {
  if (ziel === PORTAL_ZIEL_PRO) {
    const wechsel = await proWechselFuer({ billing, config, customerId });
    return wechsel?.kuendigungVorgemerkt ? null : wechsel;
  }
  if (ziel !== PORTAL_ZIEL_KUENDIGEN) return null;
  const abo = await kuendbaresAbo(bereiche, tenant);
  return abo ? { abo } : null;
}

async function legePortalSitzungAn({ bereiche, billing, config }, tenant, ziel) {
  const { customerId } = await bereiche.konto.tenantStripe(tenant);
  if (!customerId) return null;
  return billing.createPortalSession({
    customerId,
    returnUrl: `${config.server.publicUrl.replace(/\/$/, "")}${PORTAL_RETURN}`,
    ablauf: await portalAblauf({ bereiche, billing, config }, { ziel, tenant, customerId }),
  });
}

async function oeffneKundenportal({ bereiche, billing, config }, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: PORTAL_ABFRAGE }, req.query);
  if (!abfrage || !requirePublicUrl(res, config)) return;
  const tenant = req.tenant.tenantId;
  const session = await legePortalSitzungAn({ bereiche, billing, config }, tenant, abfrage.ziel);
  if (!session) return res.status(HTTP_CONFLICT).json({ error: "no_customer" });
  res.redirect(HTTP_SEE_OTHER, session.url);
}

async function zeigeZustand(dienste, req, res) {
  const { bereiche } = dienste;
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const { tenantId: tenant, kaufUnbestaetigt } = req.tenant;
  const data = await bereiche.konto.exportTenantDataGelesen(tenant);
  const kunde = await bereiche.mandant.kunde(tenant);
  const nummernsicht = await bereiche.nummern.nummernsicht(tenant);
  await zustandAntworten(dienste, { res, tenant, abfrage, data, kunde, nummernsicht, emailBerichtigbar: Boolean(kaufUnbestaetigt) });
}

async function zustandAntworten({ bereiche, accounts, config, store }, ergebnis) {
  const { res, tenant, abfrage, data, kunde, nummernsicht, emailBerichtigbar } = ergebnis;
  const ctx = { settings: kunde.settings, ownerName: kunde.ownerName ?? "" };
  const language = localeFor(abfrage.sprache).language;
  let accountEmail = null;
  if (accounts) {
    try {
      const account = await accounts.accountByTenant(tenant);
      accountEmail = account?.email ?? null;
    } catch (fehler) {
      console.error("[self-service] accountEmail lookup:", fehler.message);
    }
  }
  res.json({
    settings: ctx.settings,
    language,
    formatLocale: localeFor(language).dateLocale,
    greetingTemplates: greetingTemplatesFor(language),
    personaStyleIds: PERSONA_STYLE_IDS,
    privateNumber: maskPrivateNumber(kunde.privateNumber),
    accountEmail,
    emailBerichtigbar,
    ...(await paymentView({ bereiche, config, store }, { tenant, sprache: language })),
    numberSetupFeeCents: EINRICHTUNG_RUFNUMMER.amountCents,
    currency: config.billing.paymentCurrency,
    calls: data.calls.map(publicCall),
    actionItems: data.actionItems,
    notifications: data.notifications,
    calendar: await upcomingCalendar(store, tenant),
    agent: agentView(nummernsicht, {
      ownerName: ctx.ownerName,
      sprache: language,
    }),
  });
}

async function speichereEinstellungen({ bereiche, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  const locked = lockedSelfServiceKeys(req.body);
  if (locked.length) {
    audit("self_service_settings_denied", req, `locked=${locked}`);
    return res.status(HTTP_CONFLICT).json({ error: "country_change_unsupported", remedy: "contact_support" });
  }
  const current = (await bereiche.mandant.tenantContext(tenant)).settings;
  const { clean, rejected } = selfServicePatch(req.body || {}, current);
  let ergebnis;
  try {
    ergebnis = await bereiche.einstellungen.updateSettings(tenant, clean);
  } catch (err) {
    console.error("[self-service] Einstellungen nicht gespeichert:", err.message);
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "settings_not_saved" });
  }
  const { settings, changed } = ergebnis;
  audit(
    "self_service_settings",
    req,
    `keys=${changed.join(",") || "-"} rejected=${rejected.join(",") || "-"}`,
  );
  res.json(settings);
}

async function starteSetupCheckout({ bereiche, billing, config, store, audit }, req, res) {
  if (!requirePublicUrl(res, config)) return;
  const tenant = req.tenant.tenantId;
  const { plan: planSlug, sprache } = pruefeKoerper(res, { schema: CHECKOUT_KOERPER }, req.body);
  const locale = seitenSprache(sprache);
  if (!planSlug) return res.status(HTTP_BAD_REQUEST).json({ error: "plan_required" });
  const zumPortal = async () => {
    const portal = await legePortalSitzungAn({ bereiche, billing, config }, tenant);
    if (!portal) return res.status(HTTP_CONFLICT).json({ error: "no_customer" });
    audit("self_service_setup_checkout", req, `tenant=${tenant} plan=${planSlug} mode=portal`);
    return res.json({ url: portal.url });
  };
  if (await hasActiveSubscription(store, tenant)) return zumPortal();
  const voraussetzungen = checkoutVoraussetzungen({ config, planSlug });
  if (voraussetzungen.fehler) return res.status(voraussetzungen.fehler.status).json({ error: voraussetzungen.fehler.error });
  const { priceId } = voraussetzungen;
  const neu = await neueCheckoutSitzung(
    { store, billing, tenant, retryDelayMs: config.billing.stripeCustomerRetryDelayMs },
    (customerId) =>
      createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, locale }),
  );
  if (neu.bezahlt) return zumPortal();
  const { session, healed } = neu;
  if (healed) audit("stripe_customer_self_heal", req, `tenant=${tenant}`);
  audit(
    "self_service_setup_checkout",
    req,
    `tenant=${tenant} plan=${planSlug} mode=subscription`,
  );
  res.json({ url: session.url });
}

const KAUF_COOKIE_TTL_S = 86_400;
const LAEUFT_SCHON = Symbol("abo läuft schon");

const aboLaeuftBeiStripe = async (billing, customerId) => laeuftEinAbo(await billing.listCustomerSubscriptions(customerId));

const aboVorhanden = (res, zustand) => res.status(HTTP_CONFLICT).json({ error: "subscription_exists", zustand });

const kasseAbgelaufen = (res) => res.status(HTTP_CONFLICT).json({ error: "checkout_expired" });

async function aboLautKopie(store, tenant) {
  if (!(await hasActiveSubscription(store, tenant))) return null;
  return { zustand: (await store.aboGelesen(tenant)).abo.zustand ?? null };
}

async function aboVonStripeUebernehmen({ abgleichDienste }, req, res) {
  const { ergebnis } = await aboAbgleichen({ tenant: req.tenant.tenantId, deps: abgleichDienste(req) });
  const laeuft = ergebnis === KUNDENZUSTAND.AKTIV || ergebnis === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return aboVorhanden(res, laeuft ? ergebnis : null);
}

const istKaufOhneKonto = (kasse) => kasse.metadata[KAUF_OHNE_KONTO_MERKMAL] === "1";

async function leseKaufSitzung(billing, sessionId) {
  try {
    return await billing.retrieveCheckoutSession(sessionId);
  } catch (fehler) {
    if (fehler?.providerStatus === HTTP_NOT_FOUND) return null;
    throw fehler;
  }
}

async function kasseDesBrowsers({ billing, config }, req) {
  const sessionId = readSignedCookie(req, KAUF_COOKIE, config.auth.sessionSecret);
  const kasse = sessionId ? await leseKaufSitzung(billing, sessionId) : null;
  return kasse && { ...kasse, sessionId };
}

async function schliesseFruehereKasse(dienste, req) {
  const kasse = await kasseDesBrowsers(dienste, req);
  if (kasse?.status !== "open") return kasse;
  const ergebnis = await machUngueltig(dienste.billing, kasse.sessionId);
  return ergebnis === "bezahlt" ? kasseDesBrowsers(dienste, req) : null;
}

async function bezahltOhneKontoUndLaeuft(billing, kasse) {
  if (kasse?.status !== "complete" || !istKaufOhneKonto(kasse)) return false;
  return aboLaeuftBeiStripe(billing, kasse.customerId);
}

const gehoertNichtZumAufruf = (kasse, { tenant, gezeigt }) =>
  istKaufOhneKonto(kasse) === Boolean(tenant) || (kasse.status === "open" && kasse.sessionId !== gezeigt);

const schonBezahlt = (res, config, sessionId) =>
  res.status(HTTP_CONFLICT).json({ error: "already_paid", rueckkehr: rueckkehrUrl(config.server.publicUrl, sessionId) });

const KONTO_NICHT_PRUEFBAR = Object.freeze({ status: HTTP_SERVICE_UNAVAILABLE, error: "account_check_unavailable" });

async function kasseFuerKunden({ billing, config, store }, tenant, legeAn) {
  const neu = await neueCheckoutSitzung(
    { store, billing, tenant, retryDelayMs: config.billing.stripeCustomerRetryDelayMs },
    async (customerId) => ((await aboLaeuftBeiStripe(billing, customerId)) ? LAEUFT_SCHON : legeAn(customerId)),
  );
  return neu.session === LAEUFT_SCHON ? { bezahlt: true } : neu;
}

function eigeneKasseVoraussetzungen(config, { planSlug, tenant }) {
  if (!planSlug) return { fehler: { status: HTTP_BAD_REQUEST, error: "plan_required" } };
  if (!config.billing.stripePublishableKey) return { fehler: { status: HTTP_SERVICE_UNAVAILABLE, error: "publishable_key_unconfigured" } };
  if (!tenant && !config.auth.workosManagementApiKey) return { fehler: KONTO_NICHT_PRUEFBAR };
  return checkoutVoraussetzungen({ config, planSlug });
}

async function kaufSperrt(dienste, req, res) {
  const { billing, config, store } = dienste;
  const vorhanden = req.tenant && (await aboLautKopie(store, req.tenant.tenantId));
  if (vorhanden) return aboVorhanden(res, vorhanden.zustand);
  const fruehere = await schliesseFruehereKasse(dienste, req);
  if (await bezahltOhneKontoUndLaeuft(billing, fruehere)) return schonBezahlt(res, config, fruehere.sessionId);
  return null;
}

async function starteEigeneKasse(dienste, req, res) {
  const { billing, config, audit } = dienste;
  if (!requirePublicUrl(res, config)) return;
  const tenant = req.tenant?.tenantId;
  const { plan: planSlug, sprache } = pruefeKoerper(res, { schema: CHECKOUT_KOERPER }, req.body);
  const locale = seitenSprache(sprache);
  const { fehler, priceId } = eigeneKasseVoraussetzungen(config, { planSlug, tenant });
  if (fehler) return res.status(fehler.status).json({ error: fehler.error });
  if (await kaufSperrt(dienste, req, res)) return;
  const oberflaeche = { art: "elements", returnUrl: returnSuccessUrl(config.server.publicUrl, planSlug) };
  const legeAn = (customerId) =>
    createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, locale, oberflaeche });
  const neu = tenant ? await kasseFuerKunden(dienste, tenant, legeAn) : { session: await legeAn() };
  if (neu.bezahlt) return aboVonStripeUebernehmen(dienste, req, res);
  const { session, healed } = neu;
  if (healed) audit("stripe_customer_self_heal", req, `tenant=${tenant}`);
  audit("self_service_setup_checkout", req, `tenant=${tenant ?? "-"} plan=${planSlug} mode=elements`);
  kasseAusgeben(req, res, { config, session, locale });
}

function kasseAusgeben(req, res, { config, session, locale }) {
  const kauf = signValue(session.sessionId, config.auth.sessionSecret);
  res.append("Set-Cookie", cookieAttrs(KAUF_COOKIE, kauf, KAUF_COOKIE_TTL_S));
  const publishableKey = config.billing.stripePublishableKey;
  const email = req.tenant?.email ?? null;
  res.json({
    kasse: session.sessionId,
    clientSecret: session.clientSecret,
    publishableKey,
    email,
    zustimmung: widerrufZustimmung(locale),
    nummernlaender: kauflaender(),
  });
}

async function emailHindernis({ emailHatKonto }, eingabe) {
  const email = KAEUFER_EMAIL.safeParse(eingabe);
  if (!email.success) return { status: HTTP_BAD_REQUEST, error: "email_invalid" };
  try {
    return (await emailHatKonto(email.data)) ? { status: HTTP_CONFLICT, error: "account_exists" } : null;
  } catch (fehler) {
    console.error("[self-service] E-Mail nicht pruefbar:", fehler.message);
    return KONTO_NICHT_PRUEFBAR;
  }
}

async function gibBesucherFrei(dienste, res, { kasse, email, festhalten }) {
  if (kasse.status === "complete") return kasseAbgelaufen(res);
  const hindernis = await emailHindernis(dienste, email);
  if (hindernis) return res.status(hindernis.status).json({ error: hindernis.error });
  return festhalten();
}

async function gibKundenFrei(dienste, req, { res, kasse, festhalten }) {
  const { bereiche, billing } = dienste;
  const { customerId } = await bereiche.konto.tenantStripe(req.tenant.tenantId);
  if (kasse.customerId !== customerId) return kasseAbgelaufen(res);
  if (kasse.status !== "complete") return festhalten();
  if (!(await aboLaeuftBeiStripe(billing, customerId))) return kasseAbgelaufen(res);
  return aboVonStripeUebernehmen(dienste, req, res);
}

function zustimmungHindernis(zustimmung, aktuell) {
  if (!zustimmung) return { status: HTTP_BAD_REQUEST, koerper: { error: "consent_required" } };
  if (zustimmung.fassung === aktuell.fassung) return null;
  return { status: HTTP_CONFLICT, koerper: { error: "consent_outdated", zustimmung: aktuell } };
}

async function meldeBereit(dienste, req, res) {
  const { billing, config, store } = dienste;
  const tenant = req.tenant?.tenantId;
  const { kasse: gezeigt, email, sprache, zustimmung } = pruefeKoerper(res, { schema: BEREIT_KOERPER }, req.body);
  const aktuell = widerrufZustimmung(seitenSprache(sprache));
  const hindernis = zustimmungHindernis(zustimmung, aktuell);
  if (hindernis) return res.status(hindernis.status).json(hindernis.koerper);
  const vorhanden = tenant && (await aboLautKopie(store, tenant));
  if (vorhanden) return aboVorhanden(res, vorhanden.zustand);
  const kasse = await kasseDesBrowsers(dienste, req);
  if (!kasse || kasse.status === "expired") return kasseAbgelaufen(res);
  if (await bezahltOhneKontoUndLaeuft(billing, kasse)) return schonBezahlt(res, config, kasse.sessionId);
  if (gehoertNichtZumAufruf(kasse, { tenant, gezeigt })) return kasseAbgelaufen(res);
  const festhalten = async () => {
    await billing.setCheckoutSessionMetadata(kasse.sessionId, {
      zustimmung_wortlaut: aktuell.text,
      zustimmung_am: jetztDatum().toISOString(),
    });
    res.json({ bereit: true });
  };
  if (!tenant) return gibBesucherFrei(dienste, res, { kasse, email, festhalten });
  return gibKundenFrei(dienste, req, { res, kasse, festhalten });
}

const ZIEL_JE_ERGEBNIS = Object.freeze({
  [KUNDENZUSTAND.AKTIV]: CHECKOUT_RETURN.SUB_OK,
  [KUNDENZUSTAND.ZAHLUNG_OFFEN]: CHECKOUT_RETURN.SUB_PENDING,
  [ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE]: CHECKOUT_RETURN.SUB_PENDING,
  [KUNDENZUSTAND.BEENDET]: CHECKOUT_RETURN.SUB_FAILED,
});

async function zielNachAbgleich({ ergebnis, stripeFehler }, kaufAbgeschlossen) {
  if (stripeFehler) return CHECKOUT_RETURN.SUB_PENDING;
  const ziel = ZIEL_JE_ERGEBNIS[ergebnis];
  if (ziel) return ziel;
  return (await kaufAbgeschlossen()) ? CHECKOUT_RETURN.SUB_PENDING : CHECKOUT_RETURN.SUB_FAILED;
}

async function eigenerKaufAbgeschlossen({ bereiche, billing }, tenant, sessionId) {
  const { customerId } = await bereiche.konto.tenantStripe(tenant);
  if (!customerId) return false;
  const kasse = await leseKaufSitzung(billing, sessionId);
  return kasse?.status === "complete" && kasse.customerId === customerId;
}

async function beendeRueckkehr(dienste, req, res) {
  const { audit, abgleichDienste } = dienste;
  const tenant = req.tenant.tenantId;
  const abfrage = pruefeAbfrage(res, { schema: RUECKKEHR_ABFRAGE, meldung: "session_id_required" }, req.query);
  if (abfrage === undefined) return;

  const abgleich = await aboAbgleichen({ tenant, deps: abgleichDienste(req) });
  const aktiv = abgleich.ergebnis === KUNDENZUSTAND.AKTIV;
  audit(
    "self_service_subscribe",
    req,
    `tenant=${tenant} plan=${abfrage.plan} outcome=${aktiv ? "ok" : (abgleich.ergebnis ?? "stripe_error")}` +
      (aktiv ? ` ${profileAuditDetail(abgleich.aktivierung.profile)} ${provisionAuditDetail(abgleich.aktivierung.provisioned)}` : ""),
  );
  const ziel = await zielNachAbgleich(abgleich, () => eigenerKaufAbgeschlossen(dienste, tenant, abfrage.session_id));
  res.redirect(rueckkehrZiel(ziel, abfrage.plan));
}

const ZUSTAENDE_MIT_SITZUNG = Object.freeze([KUNDENZUSTAND.AKTIV, KUNDENZUSTAND.ZAHLUNG_OFFEN]);

async function kaufEinloesen(dienste, req, { customerId, angemeldet }) {
  const { mandantFuerStripeKunde, abgleichDienste, accounts, config, audit } = dienste;
  const mandant = await mandantFuerStripeKunde(customerId);
  if (!mandant) return { ziel: CHECKOUT_RETURN.SUB_FAILED };
  if (mandant.vergeben) return { ziel: CHECKOUT_RETURN.SUB_ACCOUNT_EXISTS };
  const tenant = mandant.id;
  const abgleich = await aboAbgleichen({ tenant, deps: abgleichDienste(req) });
  const { ergebnis } = abgleich;
  audit("self_service_subscribe", req, `tenant=${tenant} kauf=ohne_anmeldung outcome=${ergebnis ?? "stripe_error"}`);
  const ziel = await zielNachAbgleich(abgleich, () => true);
  if (!ZUSTAENDE_MIT_SITZUNG.includes(ergebnis)) return { ziel };
  if (angemeldet?.acct.tenantId === tenant) return { ziel };
  const sitzung = await accounts.sitzungAusKauf({ tenantId: tenant, ttlSeconds: config.auth.sessionTtlSeconds });
  return sitzung ? { ziel, sitzung } : { ziel: LOGIN_ROUTE };
}

async function kaufRueckkehr(dienste, { req, res, next }) {
  const { billing, config, sessions, accounts } = dienste;
  const secret = config.auth.sessionSecret;
  const sessionId = readSignedCookie(req, KAUF_COOKIE, secret);
  const abfrage = RUECKKEHR_ABFRAGE.safeParse(req.query).data;
  if (!sessionId || abfrage?.session_id !== sessionId) return next();
  const leiteWeiter = (ziel) => res.redirect(ziel === LOGIN_ROUTE ? ziel : rueckkehrZiel(ziel, abfrage.plan));
  try {
    const angemeldet = await resolveWebSession({ secret, sessions, accounts }, req);
    const kasse = await leseKaufSitzung(billing, sessionId);
    if (!kasse || !istKaufOhneKonto(kasse)) return next();
    if (kasse.status !== "complete" || !kasse.customerId) return leiteWeiter(CHECKOUT_RETURN.SUB_FAILED);
    const { ziel, sitzung } = await kaufEinloesen(dienste, req, { customerId: kasse.customerId, angemeldet });
    if (sitzung) setzeSitzungsCookie(res, { id: sitzung.id, secret, ttlSeconds: config.auth.sessionTtlSeconds });
    leiteWeiter(ziel);
  } catch (fehler) {
    console.error("[self-service] Rueckkehr nach Kauf ohne Anmeldung:", fehler.message);
    leiteWeiter(CHECKOUT_RETURN.SUB_PENDING);
  }
}

const KASSE_AUFRUFE_JE_FENSTER = 20;
const KASSE_FENSTER_MINUTEN = 15;
const KASSE_FENSTER_MS = KASSE_FENSTER_MINUTEN * MS_PER_MINUTE;

function besucherBremse() {
  const bremse = createRateLimiter(anteiligesLimit(KASSE_AUFRUFE_JE_FENSTER, config.safety.serverInstanzen), {
    windowMs: KASSE_FENSTER_MS,
  });
  return function besucherBremseMiddleware(req, res, next) {
    return req.tenant ? next() : bremse(req, res, next);
  };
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
  nummernFreigabe,
  sipRegistrar,
  mandantFuerStripeKunde,
  emailHatKonto,
  emailBerichtigen,
}) {
  const router = Router();
  const bereiche = speicherBereiche(store);
  const abgleichDienste = (req) => ({
    store, billing, config, accounts, sessions, provision, numberProvisioner, nummernFreigabe, auditStore, sipRegistrar, audit, req, mailer,
  });

  router.use(makeAboVerwaltenRoutes({ webAuthPendingMw, konto: bereiche.konto, billing, config, abgleichDienste }));

  router.get("/api/self-service/state", webAuthMw, (req, res, next) => {
    zeigeZustand({ bereiche, accounts, config, store }, req, res).catch(next);
  });

  router.post("/api/self-service/settings", webAuthMw, (req, res) =>
    speichereEinstellungen({ bereiche, audit }, req, res),
  );

  router.post("/api/self-service/private-number", webAuthMw, (req, res, next) => {
    setzePrivateNummer({ bereiche, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/konto-email", webAuthPendingMw, (req, res, next) => {
    berichtigeEmail({ bereiche, emailBerichtigen, audit }, req, res).catch(next);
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
      (req, res) => starteSetupCheckout({ bereiche, billing, config, store, audit }, req, res),
      billingUnavailable,
    ),
  );

  const kassenDienste = { bereiche, billing, config, store, audit, abgleichDienste, emailHatKonto };
  const kassenZugang = [
    webAuthOderBesucher({ secret: config.auth.sessionSecret, sessions, accounts }),
    besucherBremse(),
  ];

  router.post(
    "/api/self-service/billing/checkout-session",
    kassenZugang,
    asyncBilling((req, res) => starteEigeneKasse(kassenDienste, req, res), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/checkout-bereit",
    kassenZugang,
    asyncBilling((req, res) => meldeBereit(kassenDienste, req, res), billingUnavailable),
  );

  router.get(
    "/api/self-service/billing/return",
    (req, res, next) => {
      kaufRueckkehr({ billing, config, sessions, accounts, audit, abgleichDienste, mandantFuerStripeKunde }, { req, res, next }).catch(next);
    },
    webAuthPendingMw,
    asyncBilling(
      (req, res) => beendeRueckkehr({ bereiche, billing, audit, abgleichDienste }, req, res),
      (res, req) => res.redirect(rueckkehrZiel(CHECKOUT_RETURN.SUB_PENDING, RUECKKEHR_ABFRAGE.safeParse(req.query).data?.plan)),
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
