import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { anrufdaten } from "../../anrufdaten/eingang.ts";
import {
  EINRICHTUNG_RUFNUMMER,
  findPlan,
  verhaeltnisZuStarter,
  type AboLesung,
  type GespeicherterAnruf,
  type KundenAbo,
} from "../../begriffe/eingang.ts";
import {
  seitenSprache,
  tenantQuotaView,
  minutenpaketAngebot,
  statuszeileAusKopie,
  hasCardOnFile,
  kontingentFuerTarif,
  gesprocheneMinuten,
  voiceMinutesOf,
} from "../../billing/eingang.ts";
import { config, type MinutenJeTarif } from "../../config.ts";
import { greetingTemplatesFor, PERSONA_STYLE_IDS, localeFor, nummerStatusText } from "../../i18n/eingang.ts";
import type { kundendaten } from "../../kundendaten/eingang.ts";
import { promptLineRejection } from "../../routes/_validation.ts";
import { publicCall, upcomingCalendar } from "../../store/eingang.js";
import {
  antworteFehler,
  fehlerText,
  pruefeAbfrage,
  pruefeKoerper,
  createRateLimiter,
  createSameOriginGuard,
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_SERVICE_UNAVAILABLE,
} from "../../utils/eingang.ts";
import { betreiberKennzeichen } from "../betreiber.ts";
import { KAEUFER_EMAIL } from "../kauf-entscheidung.ts";
import type { makeEmailBerichtigen } from "../kauf-konto.ts";
import { ADRESSEN, newestAccountIfUnanimousEmail } from "../konten-ablage.ts";
import { gekuerzteNummer } from "../nummer-kuerzen.ts";
import { selfServicePatch, lockedSelfServiceKeys } from "../self-service.ts";
import { makeAboVerwaltenRoutes } from "./abo-verwalten.ts";
import { makeKasseRoutes } from "./kasse.ts";
import { makeKaufRueckkehrRoute } from "./kauf-rueckkehr.ts";
import { makeMinutenpaketRoute } from "./minutenpaket.ts";

type Abodienste = Parameters<typeof makeAboVerwaltenRoutes>[0];
type Kassendienste = Parameters<typeof makeKasseRoutes>[0];
type Rueckkehrdienste = Parameters<typeof makeKaufRueckkehrRoute>[0];
type Paketdienste = Parameters<typeof makeMinutenpaketRoute>[0]["dienste"];
type Abgleichdienste = ReturnType<Abodienste["abgleichDienste"]>;

interface Nummernsicht {
  number: string | null;
  numberStatus: string;
  numberCountry: string | null;
}

type Kundenspeicher = Pick<
  typeof kundendaten,
  "aboGelesen" | "handyBestaetigen" | "handyFensterOeffnen" | "kundeMitAbo" | "privateNummerLoeschen" | "tenantContext" | "updateSettings"
> &
  Pick<typeof anrufdaten, "anrufeFuerAnsicht"> &
  Parameters<typeof upcomingCalendar>[0] & {
    aktiveNummerVon: (tenantId: string) => Promise<unknown>;
    nummernsicht: (tenantId: string) => Promise<Nummernsicht>;
    imArbeitsschritt: <T>(zu: { tenantId: string }, arbeit: () => Promise<T>) => Promise<T>;
  };

interface Bereichsdienste {
  store: Kundenspeicher;
  config: Parameters<typeof minutenpaketAngebot>[0] & { billing: { minutenJeTarif: MinutenJeTarif; paymentCurrency: string } };
  audit: (aktion: string, req: Request, angaben: string) => unknown;
  emailBerichtigen: ReturnType<typeof makeEmailBerichtigen>;
  adminEmails: readonly string[];
}

type Abhaengigkeiten = Omit<Bereichsdienste, "adminEmails"> &
  Partial<Pick<Bereichsdienste, "adminEmails">> &
  Omit<Abodienste, "adminEmails" | "abgleichDienste"> &
  Omit<Kassendienste, "abgleichDienste"> &
  Omit<Rueckkehrdienste, "abgleichDienste"> &
  Paketdienste &
  Omit<Abgleichdienste, "audit" | "req"> & { webAuthMw: RequestHandler };

interface Ansicht {
  tenant: string;
  sprache: string;
}

function agentView(
  { number, numberStatus, numberCountry }: Nummernsicht,
  { ownerName, sprache }: { ownerName: string; sprache: string },
) {
  return {
    number,
    owner: ownerName,
    numberStatus,
    numberStatusText: nummerStatusText(sprache, numberStatus),
    numberCountry,
  };
}

function talkTimeRatioOf({ planSlug, preisKennung }: KundenAbo, minutenJeTarif: MinutenJeTarif): number | null {
  const plan = planSlug ? findPlan(planSlug) : null;
  return plan && verhaeltnisZuStarter(plan, kontingentFuerTarif(minutenJeTarif, planSlug, preisKennung) ?? null);
}

async function paymentView(
  { config, store }: Bereichsdienste,
  { tenant, sprache, aboLesung, nummernsicht }: Ansicht & { aboLesung: AboLesung; nummernsicht: Nummernsicht },
) {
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

const ZUSTAND_ABFRAGE = z.object({ sprache: z.string().catch("") });
const HANDYNUMMER = z.string().nullable().catch(null);
const PRIVATE_NUMBER_KOERPER = z.object({ privateNumber: HANDYNUMMER }).catch({ privateNumber: null });
const KONTO_EMAIL_KOERPER = z.object({ email: KAEUFER_EMAIL });
const AGENT_NAME_KOERPER = z.object({ agentName: z.unknown() }).catch({});
const EINSTELLUNGEN_KOERPER = z.object({}).passthrough().catch({});
const ANGEMELDET = z.object({
  tenant: z.object({
    tenantId: z.string(),
    sub: z.string(),
    email: z.string(),
    status: z.string(),
    kaufUnbestaetigt: z.boolean(),
  }),
});

const angemeldeterKunde = (req: Request) => ANGEMELDET.parse(req).tenant;

function nichtGespeichert(audit: Bereichsdienste["audit"], req: Request, res: Response): void {
  audit("self_service_private_number", req, "outcome=not_saved");
  antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "private_number_not_saved");
}

async function verbindeHandy({ store, audit }: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const tenant = angemeldeterKunde(req).tenantId;
  try {
    if (!(await store.aktiveNummerVon(tenant))) {
      audit("self_service_private_number", req, "outcome=connect_no_number");
      antworteFehler(res, HTTP_CONFLICT, "no_active_number");
      return;
    }
    await store.handyFensterOeffnen(tenant);
  } catch (fehler) {
    console.error("[self-service] Handy verbinden nicht gestartet:", fehlerText(fehler));
    nichtGespeichert(audit, req, res);
    return;
  }
  audit("self_service_private_number", req, "outcome=connect_opened");
  res.json({ ok: true });
}

async function bestaetigeHandy({ store, audit }: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const eingabe = pruefeKoerper(res, { schema: PRIVATE_NUMBER_KOERPER }, req.body);
  if (!eingabe) return;
  const { privateNumber } = eingabe;
  let bestaetigt: boolean;
  try {
    bestaetigt = await store.handyBestaetigen(angemeldeterKunde(req).tenantId, privateNumber);
  } catch (fehler) {
    console.error("[self-service] Handy nicht bestätigt:", fehlerText(fehler));
    nichtGespeichert(audit, req, res);
    return;
  }
  audit("self_service_private_number", req, `outcome=${bestaetigt ? "confirmed" : "confirm_rejected"}`);
  if (!bestaetigt) {
    antworteFehler(res, HTTP_CONFLICT, "private_number_not_confirmed");
    return;
  }
  res.json({ ok: true, privateNumber: gekuerzteNummer(privateNumber) });
}

async function entferneHandy({ store, audit }: Bereichsdienste, req: Request, res: Response): Promise<void> {
  try {
    await store.privateNummerLoeschen(angemeldeterKunde(req).tenantId);
  } catch (fehler) {
    console.error("[self-service] eigene Nummer nicht entfernt:", fehlerText(fehler));
    nichtGespeichert(audit, req, res);
    return;
  }
  audit("self_service_private_number", req, "outcome=cleared");
  res.json({ ok: true });
}

async function berichtigeEmail({ store, emailBerichtigen, audit }: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const eingabe = pruefeKoerper(res, { schema: KONTO_EMAIL_KOERPER, meldung: "email_invalid" }, req.body);
  if (!eingabe) return;
  const { email } = eingabe;
  const { sub, tenantId } = angemeldeterKunde(req);
  try {
    const { customerId } = (await store.aboGelesen(tenantId)).stripe;
    const hindernis = await emailBerichtigen({ sub, tenantId, email, stripeKunde: customerId });
    audit("self_service_email", req, `tenant=${tenantId} outcome=${hindernis ?? "ok"}`);
    if (hindernis) {
      antworteFehler(res, HTTP_CONFLICT, hindernis);
      return;
    }
    res.json({ email });
  } catch (fehler) {
    console.error("[self-service] E-Mail nicht berichtigt:", fehlerText(fehler));
    antworteFehler(res, HTTP_BAD_GATEWAY, "email_change_failed");
  }
}

async function zeigeBillingStatus(dienste: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const { tenantId: tenant, status } = angemeldeterKunde(req);
  const { config, store } = dienste;
  const aboLesung = await store.aboGelesen(tenant);
  const nummernsicht = await store.nummernsicht(tenant);
  const { statusLine, hasCard, subscription } = await paymentView(dienste, {
    tenant,
    sprache: abfrage.sprache,
    aboLesung,
    nummernsicht,
  });
  res.json({
    statusLine,
    hasCard,
    planSlug: subscription.planSlug,
    zustand: subscription.zustand,
    status,
    numberSetupFeeCents: EINRICHTUNG_RUFNUMMER.amountCents,
    currency: config.billing.paymentCurrency,
  });
}

async function zeigeZustand(dienste: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const kunde = angemeldeterKunde(req);
  const { tenantId: tenant, kaufUnbestaetigt: emailBerichtigbar } = kunde;
  const zustand = await dienste.store.imArbeitsschritt({ tenantId: tenant }, () =>
    leseZustand(dienste, { tenant, sprache: abfrage.sprache, emailBerichtigbar }),
  );
  res.json({ ...zustand, ...betreiberKennzeichen(kunde, dienste.adminEmails) });
}

const anrufMitMinuten = (call: GespeicherterAnruf) => ({
  ...publicCall(call),
  talkedMinutes: gesprocheneMinuten(call),
  usedMinutes: voiceMinutesOf(call),
});

async function leseZustand(
  dienste: Bereichsdienste,
  { tenant, sprache, emailBerichtigbar }: Ansicht & { emailBerichtigbar: boolean },
) {
  const { config, store } = dienste;
  const data = await store.anrufeFuerAnsicht(tenant);
  const kunde = await store.kundeMitAbo(tenant);
  const nummernsicht = await store.nummernsicht(tenant);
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
    accountEmail: newestAccountIfUnanimousEmail(ADRESSEN.parse(kunde.konten))?.email ?? null,
    emailBerichtigbar,
    ...(await paymentView(dienste, { tenant, sprache: language, aboLesung: kunde.aboLesung, nummernsicht })),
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

async function speichereEinstellungen({ store, audit }: Bereichsdienste, req: Request, res: Response): Promise<void> {
  const tenant = angemeldeterKunde(req).tenantId;
  const koerper = pruefeKoerper(res, { schema: EINSTELLUNGEN_KOERPER }, req.body);
  if (!koerper) return;
  const locked = lockedSelfServiceKeys(koerper);
  if (locked.length > 0) {
    audit("self_service_settings_denied", req, `locked=${locked.join(",")}`);
    res.status(HTTP_CONFLICT).json({ error: "country_change_unsupported", remedy: "contact_support" });
    return;
  }
  const { settings: current } = await store.tenantContext(tenant);
  const { clean, rejected } = selfServicePatch(koerper, { ...current });
  let ergebnis: Awaited<ReturnType<Kundenspeicher["updateSettings"]>>;
  try {
    ergebnis = await store.updateSettings(tenant, clean);
  } catch (fehler) {
    console.error("[self-service] Einstellungen nicht gespeichert:", fehlerText(fehler));
    antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "settings_not_saved");
    return;
  }
  const { settings, changed } = ergebnis;
  audit(
    "self_service_settings",
    req,
    `keys=${changed.join(",") || "-"} rejected=${rejected.join(",") || "-"}`,
  );
  res.json(settings);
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
  auditStore,
  sessions,
  zaehleVersuch,
  numberProvisioner,
  nummernFreigabe,
  sipRegistrar,
  mandantFuerStripeKunde,
  emailHatKonto,
  emailBerichtigen,
  adminEmails = [],
}: Abhaengigkeiten): Router {
  const router = Router();
  const dienste = { store, config, audit, emailBerichtigen, adminEmails };
  const abgleichDienste = (req: Request): Abgleichdienste => ({
    store, billing, config, accounts, sessions, provision, numberProvisioner, nummernFreigabe, auditStore, sipRegistrar, req,
    audit: (aktion, _req, angaben) => audit(aktion, req, angaben),
  });

  router.use(makeAboVerwaltenRoutes({ webAuthPendingMw, adminEmails, store, billing, config, abgleichDienste }));
  router.use(makeMinutenpaketRoute({ webAuthMw, dienste: { store, billing, config }, audit }));

  router.get("/api/self-service/state", webAuthMw, (req, res, next) => {
    zeigeZustand(dienste, req, res).catch(next);
  });

  router.post("/api/self-service/settings", webAuthMw, (req, res, next) => {
    speichereEinstellungen(dienste, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/connect", webAuthMw, (req, res, next) => {
    verbindeHandy(dienste, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/confirm", webAuthMw, (req, res, next) => {
    bestaetigeHandy(dienste, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/remove", webAuthMw, (req, res, next) => {
    entferneHandy(dienste, req, res).catch(next);
  });

  router.post("/api/self-service/konto-email", webAuthPendingMw, (req, res, next) => {
    berichtigeEmail(dienste, req, res).catch(next);
  });

  router.get("/api/self-service/billing/status", webAuthPendingMw, (req, res, next) => {
    zeigeBillingStatus(dienste, req, res).catch(next);
  });

  router.use(
    makeKasseRoutes({ billing, config, store, audit, abgleichDienste, emailHatKonto, sessions, accounts, zaehleVersuch }),
  );

  router.use(
    makeKaufRueckkehrRoute({ webAuthPendingMw, store, billing, config, sessions, accounts, audit, abgleichDienste, mandantFuerStripeKunde }),
  );

  return router;
}

export function mountSelfServiceRoutes(deps: Abhaengigkeiten & { config: { safety: { csrfEnforce: boolean } } }): Router {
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

function rejectInvalidAgentName(audit: Bereichsdienste["audit"]): RequestHandler {
  return function agentNameLimitMiddleware(req, res, next): void {
    const rejection = promptLineRejection(
      "agentName",
      pruefeKoerper(res, { schema: AGENT_NAME_KOERPER }, req.body)?.agentName,
    );
    if (!rejection) {
      next();
      return;
    }
    audit("self_service_settings_denied", req, `field=agentName reason=${rejection}`);
    res.status(HTTP_BAD_REQUEST).json({ error: "invalid_agent_name", reason: rejection });
  };
}
