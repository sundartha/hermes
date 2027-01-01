import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { KUNDENZUSTAND, kauflaender, type AboLesung } from "../../begriffe/eingang.ts";
import {
  aboAbgleichen,
  aboZustimmung,
  hasActiveSubscription,
  laeuftEinAbo,
  machUngueltig,
  neueCheckoutSitzung,
  priceIdForPlan,
  requirePublicUrl,
  seitenSprache,
  type AbgleichAbhaengigkeiten,
  type stripeBilling,
} from "../../billing/eingang.ts";
import {
  antworteFehler,
  createGeteilterRateLimiter,
  fehlerText,
  jetztDatum,
  pruefeKoerper,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_NOT_FOUND,
  HTTP_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
  MS_PER_MINUTE,
  type ZaehleVersuch,
} from "../../utils/eingang.ts";
import {
  BEREIT_KOERPER,
  CHECKOUT_KOERPER,
  istBezahltOhneKonto,
  KAEUFER_EMAIL,
  kassenLage,
  zustimmungHindernis,
  zustimmungsEintrag,
} from "../kauf-entscheidung.ts";
import { KAUF_COOKIE, readSignedCookie, setCookies, signValue } from "../sitzungs-cookie.ts";
import { webAuthOderBesucher } from "../web-auth.ts";
import { asyncBilling, billingUnavailable } from "./billing-fehler.ts";

type StripeKasse = Pick<
  typeof stripeBilling,
  "createSubscriptionCheckoutSession" | "listCustomerSubscriptions" | "retrieveCheckoutSession" | "setCheckoutSessionMetadata"
>;
type Kassenanlage = Parameters<typeof neueCheckoutSitzung>[0];
type Zugangspruefung = Parameters<typeof webAuthOderBesucher>[0];
type Seitensprache = ReturnType<typeof seitenSprache>;

export interface KassenDienste {
  billing: StripeKasse & Kassenanlage["billing"];
  store: Omit<Kassenanlage["store"], "aboGelesen"> & { aboGelesen: (tenant: string) => Promise<Pick<AboLesung, "abo" | "stripe">> };
  config: {
    server: { publicUrl: string };
    auth: { sessionSecret: string; workosManagementApiKey: string };
    billing: Parameters<typeof priceIdForPlan>[1]["billing"] & {
      stripeNumberSetupPriceId: string;
      stripePublishableKey: string;
      stripeCustomerRetryDelayMs: number;
    };
  };
  audit: (aktion: string, req: Request, angaben: string) => unknown;
  abgleichDienste: (req: Request) => AbgleichAbhaengigkeiten["deps"];
  emailHatKonto: (email: string) => Promise<boolean>;
}

interface Abhaengigkeiten extends KassenDienste {
  sessions: Zugangspruefung["sessions"];
  accounts: Zugangspruefung["accounts"];
  zaehleVersuch: ZaehleVersuch;
}

interface Ablehnung {
  status: number;
  error: string;
}

type GeleseneKasse = Awaited<ReturnType<StripeKasse["retrieveCheckoutSession"]>>;
type Browserkasse = GeleseneKasse & { sessionId: string };

const KAUF_COOKIE_TTL_S = 86_400;
const LAEUFT_SCHON = Symbol("abo läuft schon");
const KASSE_ABGELAUFEN: Ablehnung = Object.freeze({ status: HTTP_CONFLICT, error: "checkout_expired" });
const KONTO_NICHT_PRUEFBAR: Ablehnung = Object.freeze({ status: HTTP_SERVICE_UNAVAILABLE, error: "account_check_unavailable" });

const KASSE_AUFRUFE_JE_FENSTER = 20;
const KASSE_FENSTER_MINUTEN = 15;
const KASSE_FENSTER_MS = KASSE_FENSTER_MINUTEN * MS_PER_MINUTE;

const ANFRAGENDER = z.object({ tenant: z.object({ tenantId: z.string(), email: z.string().nullish() }).optional() });
const NEUE_KASSE = z.object({ sessionId: z.string(), clientSecret: z.string().optional() });
type NeueKasse = z.infer<typeof NEUE_KASSE>;

const kundeVon = (req: Request) => ANFRAGENDER.parse(req).tenant;

const anbieterStatus = (fehler: unknown): unknown => Reflect.get(Object(fehler), "providerStatus");

const rueckkehrUrl = (publicUrl: string, sessionId: string): string =>
  `${publicUrl}/api/self-service/billing/return?session_id=${sessionId}`;

const lehneAb = (res: Response, { status, error }: Ablehnung): unknown => antworteFehler(res, status, error);

const kasseAbgelaufen = (res: Response): unknown => lehneAb(res, KASSE_ABGELAUFEN);

const aboVorhanden = (res: Response, zustand: string | null): unknown =>
  res.status(HTTP_CONFLICT).json({ error: "subscription_exists", zustand });

const schonBezahlt = (res: Response, config: KassenDienste["config"], sessionId: string): unknown =>
  res.status(HTTP_CONFLICT).json({ error: "already_paid", rueckkehr: rueckkehrUrl(config.server.publicUrl, sessionId) });

const aboLaeuftBeiStripe = async (billing: StripeKasse, customerId: string): Promise<boolean> =>
  laeuftEinAbo(await billing.listCustomerSubscriptions(customerId));

async function aboLautKopie(store: KassenDienste["store"], tenant: string) {
  if (!(await hasActiveSubscription(store, tenant))) return null;
  return { zustand: (await store.aboGelesen(tenant)).abo.zustand };
}

async function aboVonStripeUebernehmen({ abgleichDienste }: KassenDienste, tenant: string, { req, res }: { req: Request; res: Response }) {
  const { ergebnis } = await aboAbgleichen({ tenant, deps: abgleichDienste(req) });
  const laeuft = ergebnis === KUNDENZUSTAND.AKTIV || ergebnis === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return aboVorhanden(res, laeuft ? ergebnis : null);
}

export async function leseKaufSitzung(billing: Pick<StripeKasse, "retrieveCheckoutSession">, sessionId: string): Promise<GeleseneKasse | null> {
  try {
    return await billing.retrieveCheckoutSession(sessionId);
  } catch (fehler) {
    if (anbieterStatus(fehler) === HTTP_NOT_FOUND) return null;
    throw fehler;
  }
}

const kassenKennung = (config: KassenDienste["config"], req: Request): string | null =>
  readSignedCookie(req, KAUF_COOKIE, config.auth.sessionSecret);

async function kasseDesBrowsers({ billing, config }: KassenDienste, req: Request): Promise<Browserkasse | null> {
  const sessionId = kassenKennung(config, req);
  if (!sessionId) return null;
  const kasse = await leseKaufSitzung(billing, sessionId);
  return kasse && { ...kasse, sessionId };
}

async function schliesseFruehereKasse(dienste: KassenDienste, req: Request): Promise<Browserkasse | null> {
  const kasse = await kasseDesBrowsers(dienste, req);
  if (kasse?.status !== "open") return kasse;
  const ergebnis = await machUngueltig(dienste.billing, kasse.sessionId);
  return ergebnis === "bezahlt" ? kasseDesBrowsers(dienste, req) : null;
}

async function bezahltOhneKontoUndLaeuft(billing: StripeKasse, kasse: GeleseneKasse): Promise<boolean> {
  if (!istBezahltOhneKonto(kasse)) return false;
  if (!kasse.customerId) throw new Error("Bezahlte Kasse ohne Kundennummer, laufendes Abo nicht prüfbar");
  return aboLaeuftBeiStripe(billing, kasse.customerId);
}

function kassenVoraussetzungen(config: KassenDienste["config"], { planSlug, tenant }: { planSlug: string | null; tenant: string | undefined }) {
  if (!planSlug) return { fehler: { status: HTTP_BAD_REQUEST, error: "plan_required" } };
  if (!config.billing.stripePublishableKey) return { fehler: { status: HTTP_SERVICE_UNAVAILABLE, error: "publishable_key_unconfigured" } };
  if (!tenant && !config.auth.workosManagementApiKey) return { fehler: KONTO_NICHT_PRUEFBAR };
  const priceId = priceIdForPlan(planSlug, config);
  if (!priceId) return { fehler: { status: HTTP_SERVER_ERROR, error: "plan_unconfigured" } };
  if (!config.billing.stripeNumberSetupPriceId) return { fehler: { status: HTTP_SERVER_ERROR, error: "setup_price_unconfigured" } };
  return { planSlug, priceId };
}

async function kaufSperrt(dienste: KassenDienste, tenant: string | undefined, { req, res }: { req: Request; res: Response }): Promise<boolean> {
  const { billing, config, store } = dienste;
  const vorhanden = tenant ? await aboLautKopie(store, tenant) : null;
  if (vorhanden) {
    aboVorhanden(res, vorhanden.zustand);
    return true;
  }
  const fruehere = await schliesseFruehereKasse(dienste, req);
  if (!fruehere || !(await bezahltOhneKontoUndLaeuft(billing, fruehere))) return false;
  schonBezahlt(res, config, fruehere.sessionId);
  return true;
}

interface Kaufwunsch {
  planSlug: string;
  priceId: string;
  locale: Seitensprache;
}

async function legeKasseAn(
  { billing, config }: KassenDienste,
  { planSlug, priceId, locale }: Kaufwunsch,
  kunde: { tenantRef: string; customerId: string } | Record<string, never> = {},
): Promise<NeueKasse> {
  const session = await billing.createSubscriptionCheckoutSession({
    ...kunde,
    priceId,
    planSlug,
    returnUrl: `${rueckkehrUrl(config.server.publicUrl, "{CHECKOUT_SESSION_ID}")}&plan=${planSlug}`,
    einrichtungPriceId: config.billing.stripeNumberSetupPriceId,
    locale,
  });
  return NEUE_KASSE.parse(session);
}

async function kasseFuerKunden(
  dienste: KassenDienste,
  { tenant, wunsch }: { tenant: string; wunsch: Kaufwunsch },
  { req, res }: { req: Request; res: Response },
): Promise<NeueKasse | null> {
  const { billing, config, store, audit } = dienste;
  const neu = await neueCheckoutSitzung<NeueKasse | typeof LAEUFT_SCHON>(
    { store, billing, tenant, retryDelayMs: config.billing.stripeCustomerRetryDelayMs },
    async (customerId) =>
      (await aboLaeuftBeiStripe(billing, customerId)) ? LAEUFT_SCHON : legeKasseAn(dienste, wunsch, { tenantRef: tenant, customerId }),
  );
  if (neu.bezahlt || neu.session === LAEUFT_SCHON) {
    await aboVonStripeUebernehmen(dienste, tenant, { req, res });
    return null;
  }
  if (neu.healed) audit("stripe_customer_self_heal", req, `tenant=${tenant}`);
  return neu.session;
}

function kasseAusgeben(req: Request, res: Response, { config, session, locale }: { config: KassenDienste["config"]; session: NeueKasse; locale: Seitensprache }) {
  const kauf = signValue(session.sessionId, config.auth.sessionSecret);
  setCookies(res, [[KAUF_COOKIE, kauf, KAUF_COOKIE_TTL_S]]);
  res.json({
    kasse: session.sessionId,
    clientSecret: session.clientSecret,
    publishableKey: config.billing.stripePublishableKey,
    email: kundeVon(req)?.email ?? null,
    zustimmung: aboZustimmung(locale).gezeigt,
    nummernlaender: kauflaender(),
  });
}

async function starteEigeneKasse(dienste: KassenDienste, req: Request, res: Response): Promise<void> {
  const { config, audit } = dienste;
  if (!requirePublicUrl(res, config)) return;
  const tenant = kundeVon(req)?.tenantId;
  const koerper = pruefeKoerper(res, { schema: CHECKOUT_KOERPER }, req.body);
  if (!koerper) return;
  const { fehler, planSlug, priceId } = kassenVoraussetzungen(config, { planSlug: koerper.plan, tenant });
  if (fehler) {
    lehneAb(res, fehler);
    return;
  }
  if (await kaufSperrt(dienste, tenant, { req, res })) return;
  const locale = seitenSprache(koerper.sprache);
  const wunsch = { planSlug, priceId, locale };
  const session = tenant ? await kasseFuerKunden(dienste, { tenant, wunsch }, { req, res }) : await legeKasseAn(dienste, wunsch);
  if (!session) return;
  audit("self_service_setup_checkout", req, `tenant=${tenant ?? "-"} plan=${planSlug} mode=elements`);
  kasseAusgeben(req, res, { config, session, locale });
}

async function emailHindernis({ emailHatKonto }: KassenDienste, eingabe: unknown): Promise<Ablehnung | null> {
  const email = KAEUFER_EMAIL.safeParse(eingabe);
  if (!email.success) return { status: HTTP_BAD_REQUEST, error: "email_invalid" };
  try {
    return (await emailHatKonto(email.data)) ? { status: HTTP_CONFLICT, error: "account_exists" } : null;
  } catch (fehler) {
    console.error("[self-service] E-Mail nicht pruefbar:", fehlerText(fehler));
    return KONTO_NICHT_PRUEFBAR;
  }
}

type Zustimmungseintrag = ReturnType<typeof zustimmungsEintrag>;

async function haltZustimmungFest(billing: StripeKasse, sessionId: string, eintrag: Zustimmungseintrag): Promise<GeleseneKasse | null> {
  try {
    return await billing.setCheckoutSessionMetadata(sessionId, eintrag);
  } catch (fehler) {
    const status = anbieterStatus(fehler);
    if (status === HTTP_NOT_FOUND) return null;
    if (status !== HTTP_BAD_REQUEST) throw fehler;
    const kasse = await leseKaufSitzung(billing, sessionId);
    if (kasse?.status === "open") throw fehler;
    return kasse;
  }
}

interface Besucherkasse {
  kasse: Browserkasse | null;
  hindernis: Ablehnung | null;
}

async function kasseDesBesuchers(
  dienste: KassenDienste,
  req: Request,
  { gezeigt, email, eintrag }: { gezeigt: unknown; email: unknown; eintrag: Zustimmungseintrag | null },
): Promise<Besucherkasse> {
  const { billing, config } = dienste;
  const sessionId = kassenKennung(config, req);
  if (!sessionId) return { kasse: null, hindernis: null };
  const hindernis = sessionId === gezeigt ? await emailHindernis(dienste, email) : KASSE_ABGELAUFEN;
  if (hindernis || !eintrag) return { kasse: await kasseDesBrowsers(dienste, req), hindernis };
  const kasse = await haltZustimmungFest(billing, sessionId, eintrag);
  return { kasse: kasse && { ...kasse, sessionId }, hindernis: null };
}

function gibBesucherFrei(res: Response, kasse: Browserkasse, hindernis: Ablehnung | null): unknown {
  if (kasse.status === "complete") return kasseAbgelaufen(res);
  if (hindernis) return lehneAb(res, hindernis);
  return res.json({ bereit: true });
}

async function gibKundenFrei(
  dienste: KassenDienste,
  { tenant, kasse, eintrag }: { tenant: string; kasse: Browserkasse; eintrag: Zustimmungseintrag | null },
  { req, res }: { req: Request; res: Response },
): Promise<unknown> {
  const { store, billing } = dienste;
  const { customerId } = (await store.aboGelesen(tenant)).stripe;
  if (!customerId || kasse.customerId !== customerId) return kasseAbgelaufen(res);
  if (kasse.status === "complete") {
    if (!(await aboLaeuftBeiStripe(billing, customerId))) return kasseAbgelaufen(res);
    return aboVonStripeUebernehmen(dienste, tenant, { req, res });
  }
  if (eintrag) await billing.setCheckoutSessionMetadata(kasse.sessionId, eintrag);
  return res.json({ bereit: true });
}

interface Freigabewunsch {
  tenant: string | undefined;
  gezeigt: unknown;
  email: unknown;
  eintrag: Zustimmungseintrag | null;
}

async function gibKasseFrei(
  dienste: KassenDienste,
  { tenant, gezeigt, email, eintrag }: Freigabewunsch,
  { req, res }: { req: Request; res: Response },
): Promise<unknown> {
  const { billing, config } = dienste;
  const { kasse, hindernis } = tenant
    ? { kasse: await kasseDesBrowsers(dienste, req), hindernis: null }
    : await kasseDesBesuchers(dienste, req, { gezeigt, email, eintrag });
  if (!kasse) return kasseAbgelaufen(res);
  if (await bezahltOhneKontoUndLaeuft(billing, kasse)) return schonBezahlt(res, config, kasse.sessionId);
  if (kassenLage(kasse, { tenant, gezeigt }) === "abgelaufen") return kasseAbgelaufen(res);
  if (!tenant) return gibBesucherFrei(res, kasse, hindernis);
  return gibKundenFrei(dienste, { tenant, kasse, eintrag }, { req, res });
}

async function meldeBereit(dienste: KassenDienste, req: Request, { res, haeltFest }: { res: Response; haeltFest: boolean }): Promise<unknown> {
  const tenant = kundeVon(req)?.tenantId;
  const koerper = pruefeKoerper(res, { schema: BEREIT_KOERPER }, req.body);
  if (!koerper) return undefined;
  const { kasse: gezeigt, email, sprache, zustimmung } = koerper;
  const { gezeigt: aktuell, wortlaut } = aboZustimmung(seitenSprache(sprache));
  const zustimmungFehlt = zustimmungHindernis(zustimmung, aktuell);
  if (zustimmungFehlt) return res.status(zustimmungFehlt.status).json(zustimmungFehlt.koerper);
  const vorhanden = tenant ? await aboLautKopie(dienste.store, tenant) : null;
  if (vorhanden) return aboVorhanden(res, vorhanden.zustand);
  const eintrag = haeltFest ? zustimmungsEintrag(wortlaut, jetztDatum()) : null;
  return gibKasseFrei(dienste, { tenant, gezeigt, email, eintrag }, { req, res });
}

function besucherBremse(zaehleVersuch: ZaehleVersuch): RequestHandler {
  const bremse = createGeteilterRateLimiter({
    zaehlen: zaehleVersuch,
    zweck: "kasse",
    limit: KASSE_AUFRUFE_JE_FENSTER,
    windowMs: KASSE_FENSTER_MS,
  });
  return function besucherBremseMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (kundeVon(req)) next();
    else bremse(req, res, next);
  };
}

export function makeKasseRoutes({ sessions, accounts, zaehleVersuch, ...dienste }: Abhaengigkeiten): Router {
  const router = Router();
  const zugang = [
    webAuthOderBesucher({ secret: dienste.config.auth.sessionSecret, sessions, accounts }),
    besucherBremse(zaehleVersuch),
  ];

  router.post(
    "/api/self-service/billing/checkout-session",
    zugang,
    asyncBilling((req, res) => starteEigeneKasse(dienste, req, res), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/checkout-bereit",
    zugang,
    asyncBilling((req, res) => meldeBereit(dienste, req, { res, haeltFest: true }), billingUnavailable),
  );

  router.post(
    "/api/self-service/billing/checkout-pruefung",
    zugang,
    asyncBilling((req, res) => meldeBereit(dienste, req, { res, haeltFest: false }), billingUnavailable),
  );

  return router;
}
