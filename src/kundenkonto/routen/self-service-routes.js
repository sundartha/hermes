import { Router } from "express";
import { z } from "zod";
import {
  pruefeAbfrage,
  pruefeKoerper,
  createGeteilterRateLimiter,
  createRateLimiter,
  createSameOriginGuard,
  jetztDatum,
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_MINUTE,
} from "../../utils/eingang.ts";
import { config } from "../../config.ts";
import { promptLineRejection } from "../../routes/_validation.ts";
import {
  BEKANNTER_PLAN,
  BEREIT_KOERPER,
  CHECKOUT_KOERPER,
  istBezahltOhneKonto,
  istEigenerKauf,
  istKaufOhneKonto,
  KAEUFER_EMAIL,
  kassenLage,
  zielNachAbgleich,
  zielOhneErkanntesAbo,
  zustimmungHindernis,
  zustimmungsEintrag,
} from "../kauf-entscheidung.ts";
import { gekuerzteNummer } from "../nummer-kuerzen.ts";
import { selfServicePatch, lockedSelfServiceKeys } from "../self-service.js";
import { greetingTemplatesFor, PERSONA_STYLE_IDS, localeFor, nummerStatusText } from "../../i18n/eingang.ts";
import {
  neueCheckoutSitzung,
  requirePublicUrl,
  priceIdForPlan,
  hasActiveSubscription,
  seitenSprache,
  aboAbgleichen,
  aboZustimmung,
  machUngueltig,
  profileAuditDetail,
  provisionAuditDetail,
  tenantQuotaView,
  minutenpaketAngebot,
  statuszeileAusKopie,
  hasCardOnFile,
  kontingentFuerTarif,
  laeuftEinAbo,
  gesprocheneMinuten,
  voiceMinutesOf,
} from "../../billing/eingang.ts";
import {
  cookieAttrs,
  KAUF_COOKIE,
  LOGIN_ROUTE,
  newestAccountIfUnanimousEmail,
  readSignedCookie,
  resolveWebSession,
  setzeSitzungsCookie,
  signValue,
  webAuthOderBesucher,
} from "../web-auth.js";
import { betreiberKennzeichen } from "../betreiber.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";
import { makeAboVerwaltenRoutes } from "./abo-verwalten.ts";
import { makeMinutenpaketRoute } from "./minutenpaket.ts";
import {
  KUNDENZUSTAND,
  EINRICHTUNG_RUFNUMMER,
  findPlan,
  kauflaender,
  verhaeltnisZuStarter,
} from "../../begriffe/eingang.ts";
import {
  publicCall,
  speicherBereiche,
  upcomingCalendar,
} from "../../store/eingang.js";
import { CHECKOUT_RETURN, rueckkehrZiel } from "../portal-paths.js";

function agentView({ number, numberStatus, numberCountry }, { ownerName, sprache }) {
  return {
    number,
    owner: ownerName,
    numberStatus,
    numberStatusText: nummerStatusText(sprache, numberStatus),
    numberCountry,
  };
}

function talkTimeRatioOf({ planSlug, preisKennung }, minutenJeTarif) {
  const plan = findPlan(planSlug);
  return plan && verhaeltnisZuStarter(plan, kontingentFuerTarif(minutenJeTarif, planSlug, preisKennung));
}

async function paymentView({ config, store }, { tenant, sprache, aboLesung, nummernsicht }) {
  const { abo, stripe } = aboLesung;
  const { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand } = abo;
  const { minutenJeTarif } = config.billing;
  const quota = await tenantQuotaView(store, tenant, { abo, minutenJeTarif });
  return {
    statusLine: statuszeileAusKopie({ sprache, aboLesung, agent: nummernsicht, quota }),
    hasCard: hasCardOnFile(stripe),
    subscription: { planSlug, currentPeriodEnd, cancelAtPeriodEnd, zustand, talkTimeRatio: talkTimeRatioOf(abo, minutenJeTarif) },
    quota,
  };
}

const rueckkehrUrl = (publicUrl, sessionId) => `${publicUrl}/api/self-service/billing/return?session_id=${sessionId}`;

function returnSuccessUrl(publicUrl, planSlug) {
  return `${rueckkehrUrl(publicUrl, "{CHECKOUT_SESSION_ID}")}&plan=${planSlug}`;
}

function createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, locale }) {
  return billing.createSubscriptionCheckoutSession({
    tenantRef: tenant,
    customerId,
    priceId,
    planSlug,
    returnUrl: returnSuccessUrl(config.server.publicUrl, planSlug),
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
const RUECKKEHR_ABFRAGE = z.object({ session_id: z.string().min(1), plan: BEKANNTER_PLAN });
const koerperMit = (felder) => z.object(felder).catch({});
const PRIVATE_NUMBER_KOERPER = koerperMit({ privateNumber: z.unknown() });
const KONTO_EMAIL_KOERPER = koerperMit({ email: z.unknown() });
const AGENT_NAME_KOERPER = koerperMit({ agentName: z.unknown() });

async function verbindeHandy({ bereiche, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  try {
    if (!(await bereiche.nummern.aktiveNummerVon(tenant))) {
      audit("self_service_private_number", req, "outcome=connect_no_number");
      return res.status(HTTP_CONFLICT).json({ error: "no_active_number" });
    }
    await bereiche.konto.handyFensterOeffnen(tenant);
  } catch (fehler) {
    console.error("[self-service] Handy verbinden nicht gestartet:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, "outcome=connect_opened");
  res.json({ ok: true });
}

async function bestaetigeHandy({ bereiche, audit }, req, res) {
  const { privateNumber } = pruefeKoerper(res, { schema: PRIVATE_NUMBER_KOERPER }, req.body);
  let bestaetigt;
  try {
    bestaetigt = await bereiche.konto.handyBestaetigen(req.tenant.tenantId, privateNumber);
  } catch (fehler) {
    console.error("[self-service] Handy nicht bestätigt:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, `outcome=${bestaetigt ? "confirmed" : "confirm_rejected"}`);
  if (!bestaetigt) return res.status(HTTP_CONFLICT).json({ error: "private_number_not_confirmed" });
  res.json({ ok: true, privateNumber: gekuerzteNummer(privateNumber) });
}

async function entferneHandy({ bereiche, audit }, req, res) {
  try {
    await bereiche.konto.privateNummerLoeschen(req.tenant.tenantId);
  } catch (fehler) {
    console.error("[self-service] eigene Nummer nicht entfernt:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, "outcome=cleared");
  res.json({ ok: true });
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
  const aboLesung = await store.aboGelesen(tenant);
  const nummernsicht = await bereiche.nummern.nummernsicht(tenant);
  const { statusLine, hasCard, subscription } = await paymentView(
    { config, store },
    { tenant, sprache: abfrage.sprache, aboLesung, nummernsicht },
  );
  res.json({
    statusLine,
    hasCard,
    planSlug: subscription.planSlug,
    zustand: subscription.zustand,
    status: req.tenant.status,
    numberSetupFeeCents: EINRICHTUNG_RUFNUMMER.amountCents,
    currency: config.billing.paymentCurrency,
  });
}

async function zeigeZustand(dienste, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const { tenantId: tenant, kaufUnbestaetigt } = req.tenant;
  const zustand = await dienste.store.imArbeitsschritt({ tenantId: tenant }, () =>
    leseZustand(dienste, { tenant, sprache: abfrage.sprache, emailBerichtigbar: Boolean(kaufUnbestaetigt) }),
  );
  res.json({ ...zustand, ...betreiberKennzeichen(req.tenant, dienste.adminEmails) });
}

const anrufMitMinuten = (call) => ({
  ...publicCall(call),
  talkedMinutes: gesprocheneMinuten(call),
  usedMinutes: voiceMinutesOf(call),
});

async function leseZustand({ bereiche, config, store }, { tenant, sprache, emailBerichtigbar }) {
  const data = await store.anrufeFuerAnsicht(tenant);
  const kunde = await store.kundeMitAbo(tenant);
  const nummernsicht = await bereiche.nummern.nummernsicht(tenant);
  const ctx = { settings: kunde.settings, ownerName: kunde.ownerName ?? "" };
  const language = localeFor(sprache).language;
  return {
    settings: ctx.settings,
    language,
    formatLocale: localeFor(language).dateLocale,
    greetingTemplates: greetingTemplatesFor(language),
    personaStyleIds: PERSONA_STYLE_IDS,
    privateNumber: gekuerzteNummer(kunde.privateNumber),
    handyFenster: kunde.handyFenster,
    accountEmail: newestAccountIfUnanimousEmail(kunde.konten)?.email ?? null,
    emailBerichtigbar,
    ...(await paymentView({ config, store }, { tenant, sprache: language, aboLesung: kunde.aboLesung, nummernsicht })),
    minutePacks: minutenpaketAngebot(config, seitenSprache(language)),
    numberSetupFeeCents: EINRICHTUNG_RUFNUMMER.amountCents,
    currency: config.billing.paymentCurrency,
    calls: data.calls.map(anrufMitMinuten),
    actionItems: data.actionItems,
    notifications: data.notifications,
    calendar: await upcomingCalendar(store, tenant),
    agent: agentView(nummernsicht, {
      ownerName: ctx.ownerName,
      sprache: language,
    }),
  };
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

const KAUF_COOKIE_TTL_S = 86_400;
const LAEUFT_SCHON = Symbol("abo läuft schon");

const aboLaeuftBeiStripe = async (billing, customerId) => laeuftEinAbo(await billing.listCustomerSubscriptions(customerId));

const aboVorhanden = (res, zustand) => res.status(HTTP_CONFLICT).json({ error: "subscription_exists", zustand });

const KASSE_ABGELAUFEN = Object.freeze({ status: HTTP_CONFLICT, error: "checkout_expired" });

const lehneAb = (res, { status, error }) => res.status(status).json({ error });

const kasseAbgelaufen = (res) => lehneAb(res, KASSE_ABGELAUFEN);

async function aboLautKopie(store, tenant) {
  if (!(await hasActiveSubscription(store, tenant))) return null;
  return { zustand: (await store.aboGelesen(tenant)).abo.zustand ?? null };
}

async function aboVonStripeUebernehmen({ abgleichDienste }, req, res) {
  const { ergebnis } = await aboAbgleichen({ tenant: req.tenant.tenantId, deps: abgleichDienste(req) });
  const laeuft = ergebnis === KUNDENZUSTAND.AKTIV || ergebnis === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return aboVorhanden(res, laeuft ? ergebnis : null);
}

async function leseKaufSitzung(billing, sessionId) {
  try {
    return await billing.retrieveCheckoutSession(sessionId);
  } catch (fehler) {
    if (fehler.providerStatus === HTTP_NOT_FOUND) return null;
    throw fehler;
  }
}

const kassenKennung = (config, req) => readSignedCookie(req, KAUF_COOKIE, config.auth.sessionSecret);

async function kasseDesBrowsers({ billing, config }, req) {
  const sessionId = kassenKennung(config, req);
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
  if (!kasse || !istBezahltOhneKonto(kasse)) return false;
  return aboLaeuftBeiStripe(billing, kasse.customerId);
}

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
  if (fehler) return lehneAb(res, fehler);
  if (await kaufSperrt(dienste, req, res)) return;
  const legeAn = (customerId) =>
    createCheckoutSession({ billing, config, tenant, customerId, planSlug, priceId, locale });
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
    zustimmung: aboZustimmung(locale).gezeigt,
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

async function haltZustimmungFest(billing, sessionId, eintrag) {
  try {
    return await billing.setCheckoutSessionMetadata(sessionId, eintrag);
  } catch (fehler) {
    if (fehler.providerStatus === HTTP_NOT_FOUND) return null;
    if (fehler.providerStatus !== HTTP_BAD_REQUEST) throw fehler;
    const kasse = await leseKaufSitzung(billing, sessionId);
    if (kasse?.status === "open") throw fehler;
    return kasse;
  }
}

async function kasseDesBesuchers(dienste, req, { gezeigt, email, eintrag }) {
  const { billing, config } = dienste;
  const sessionId = kassenKennung(config, req);
  if (!sessionId) return { kasse: null };
  const hindernis = sessionId === gezeigt ? await emailHindernis(dienste, email) : KASSE_ABGELAUFEN;
  if (hindernis || !eintrag) return { kasse: await kasseDesBrowsers(dienste, req), hindernis };
  const kasse = await haltZustimmungFest(billing, sessionId, eintrag);
  return { kasse: kasse && { ...kasse, sessionId } };
}

function gibBesucherFrei(res, { kasse, hindernis }) {
  if (kasse.status === "complete") return kasseAbgelaufen(res);
  if (hindernis) return lehneAb(res, hindernis);
  res.json({ bereit: true });
}

async function gibKundenFrei(dienste, req, { res, kasse, eintrag }) {
  const { bereiche, billing } = dienste;
  const { customerId } = await bereiche.konto.tenantStripe(req.tenant.tenantId);
  if (kasse.customerId !== customerId) return kasseAbgelaufen(res);
  if (kasse.status === "complete") {
    if (!(await aboLaeuftBeiStripe(billing, customerId))) return kasseAbgelaufen(res);
    return aboVonStripeUebernehmen(dienste, req, res);
  }
  if (eintrag) await billing.setCheckoutSessionMetadata(kasse.sessionId, eintrag);
  res.json({ bereit: true });
}

async function meldeBereit(dienste, req, { res, haeltFest }) {
  const { billing, config, store } = dienste;
  const tenant = req.tenant?.tenantId;
  const { kasse: gezeigt, email, sprache, zustimmung } = pruefeKoerper(res, { schema: BEREIT_KOERPER }, req.body);
  const { gezeigt: aktuell, wortlaut } = aboZustimmung(seitenSprache(sprache));
  const zustimmungFehlt = zustimmungHindernis(zustimmung, aktuell);
  if (zustimmungFehlt) return res.status(zustimmungFehlt.status).json(zustimmungFehlt.koerper);
  const vorhanden = tenant && (await aboLautKopie(store, tenant));
  if (vorhanden) return aboVorhanden(res, vorhanden.zustand);
  const eintrag = haeltFest ? zustimmungsEintrag(wortlaut, jetztDatum()) : null;
  const { kasse, hindernis } = tenant
    ? { kasse: await kasseDesBrowsers(dienste, req) }
    : await kasseDesBesuchers(dienste, req, { gezeigt, email, eintrag });
  if (await bezahltOhneKontoUndLaeuft(billing, kasse)) return schonBezahlt(res, config, kasse.sessionId);
  if (kassenLage(kasse, { tenant, gezeigt }) === "abgelaufen") return kasseAbgelaufen(res);
  if (!tenant) return gibBesucherFrei(res, { kasse, hindernis });
  return gibKundenFrei(dienste, req, { res, kasse, eintrag });
}

async function eigenerKaufAbgeschlossen({ bereiche, billing }, tenant, sessionId) {
  const { customerId } = await bereiche.konto.tenantStripe(tenant);
  if (!customerId) return false;
  return istEigenerKauf(await leseKaufSitzung(billing, sessionId), customerId);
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
  const ziel = zielNachAbgleich(abgleich) ?? zielOhneErkanntesAbo(await eigenerKaufAbgeschlossen(dienste, tenant, abfrage.session_id));
  res.redirect(rueckkehrZiel(ziel, abfrage.plan));
}

const ZUSTAENDE_MIT_SITZUNG = Object.freeze([KUNDENZUSTAND.AKTIV, KUNDENZUSTAND.ZAHLUNG_OFFEN]);

async function kaufEinloesen(dienste, req, { customerId, angemeldet }) {
  const { store, mandantFuerStripeKunde, abgleichDienste, accounts, config, audit } = dienste;
  const seit = await store.stripeAbgleich.uhr();
  const mandant = await mandantFuerStripeKunde(customerId);
  if (!mandant) return { ziel: CHECKOUT_RETURN.SUB_FAILED };
  if (mandant.vergeben) return { ziel: CHECKOUT_RETURN.SUB_ACCOUNT_EXISTS };
  const tenant = mandant.id;
  const abgleich = await aboAbgleichen({ tenant, seit, gelesen: mandant.gelesen, deps: abgleichDienste(req) });
  const { ergebnis } = abgleich;
  audit("self_service_subscribe", req, `tenant=${tenant} kauf=ohne_anmeldung outcome=${ergebnis ?? "stripe_error"}`);
  const ziel = zielNachAbgleich(abgleich) ?? zielOhneErkanntesAbo(true);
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

function besucherBremse(zaehleVersuch) {
  const bremse = createGeteilterRateLimiter({
    zaehlen: zaehleVersuch,
    zweck: "kasse",
    limit: KASSE_AUFRUFE_JE_FENSTER,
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
  zaehleVersuch,
  numberProvisioner = null,
  nummernFreigabe,
  sipRegistrar,
  mandantFuerStripeKunde,
  emailHatKonto,
  emailBerichtigen,
  adminEmails = [],
}) {
  const router = Router();
  const bereiche = speicherBereiche(store);
  const abgleichDienste = (req) => ({
    store, billing, config, accounts, sessions, provision, numberProvisioner, nummernFreigabe, auditStore, sipRegistrar, audit, req, mailer,
  });

  router.use(makeAboVerwaltenRoutes({ webAuthPendingMw, adminEmails, store, konto: bereiche.konto, billing, config, abgleichDienste }));
  router.use(makeMinutenpaketRoute({ webAuthMw, konto: bereiche.konto, dienste: { store, billing, config }, audit }));

  router.get("/api/self-service/state", webAuthMw, (req, res, next) => {
    zeigeZustand({ bereiche, config, store, adminEmails }, req, res).catch(next);
  });

  router.post("/api/self-service/settings", webAuthMw, (req, res) =>
    speichereEinstellungen({ bereiche, audit }, req, res),
  );

  router.post("/api/self-service/private-number/connect", webAuthMw, (req, res, next) => {
    verbindeHandy({ bereiche, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/confirm", webAuthMw, (req, res, next) => {
    bestaetigeHandy({ bereiche, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/remove", webAuthMw, (req, res, next) => {
    entferneHandy({ bereiche, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/konto-email", webAuthPendingMw, (req, res, next) => {
    berichtigeEmail({ bereiche, emailBerichtigen, audit }, req, res).catch(next);
  });

  router.get("/api/self-service/billing/status", webAuthPendingMw, (req, res, next) => {
    zeigeBillingStatus({ bereiche, config, store }, req, res).catch(next);
  });

  const kassenDienste = { bereiche, billing, config, store, audit, abgleichDienste, emailHatKonto };
  const kassenZugang = [
    webAuthOderBesucher({ secret: config.auth.sessionSecret, sessions, accounts }),
    besucherBremse(zaehleVersuch),
  ];

  router.post(
    "/api/self-service/billing/checkout-session",
    kassenZugang,
    asyncBilling((req, res) => starteEigeneKasse(kassenDienste, req, res), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/checkout-bereit",
    kassenZugang,
    asyncBilling((req, res) => meldeBereit(kassenDienste, req, { res, haeltFest: true }), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/checkout-pruefung",
    kassenZugang,
    asyncBilling((req, res) => meldeBereit(kassenDienste, req, { res, haeltFest: false }), billingUnavailable),
  );

  router.get(
    "/api/self-service/billing/return",
    (req, res, next) => {
      kaufRueckkehr({ store, billing, config, sessions, accounts, audit, abgleichDienste, mandantFuerStripeKunde }, { req, res, next }).catch(next);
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
  const begrenzer = createRateLimiter(config.safety.rateLimitPerMin);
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
