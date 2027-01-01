import { Router } from "express";
import { z } from "zod";
import {
  pruefeAbfrage,
  pruefeKoerper,
  createRateLimiter,
  createSameOriginGuard,
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_SERVICE_UNAVAILABLE,
} from "../../utils/eingang.ts";
import { config } from "../../config.ts";
import { promptLineRejection } from "../../routes/_validation.ts";
import { KAEUFER_EMAIL } from "../kauf-entscheidung.ts";
import { gekuerzteNummer } from "../nummer-kuerzen.ts";
import { selfServicePatch, lockedSelfServiceKeys } from "../self-service.ts";
import { greetingTemplatesFor, PERSONA_STYLE_IDS, localeFor, nummerStatusText } from "../../i18n/eingang.ts";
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
import { newestAccountIfUnanimousEmail } from "../konten-ablage.ts";
import { betreiberKennzeichen } from "../betreiber.ts";
import { makeAboVerwaltenRoutes } from "./abo-verwalten.ts";
import { makeKasseRoutes } from "./kasse.ts";
import { makeKaufRueckkehrRoute } from "./kauf-rueckkehr.ts";
import { makeMinutenpaketRoute } from "./minutenpaket.ts";
import {
  EINRICHTUNG_RUFNUMMER,
  findPlan,
  verhaeltnisZuStarter,
} from "../../begriffe/eingang.ts";
import {
  publicCall,
  upcomingCalendar,
} from "../../store/eingang.js";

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

const ZUSTAND_ABFRAGE = z.object({ sprache: z.string().catch("") });
const koerperMit = (felder) => z.object(felder).catch({});
const PRIVATE_NUMBER_KOERPER = koerperMit({ privateNumber: z.unknown() });
const KONTO_EMAIL_KOERPER = koerperMit({ email: z.unknown() });
const AGENT_NAME_KOERPER = koerperMit({ agentName: z.unknown() });

async function verbindeHandy({ store, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  try {
    if (!(await store.aktiveNummerVon(tenant))) {
      audit("self_service_private_number", req, "outcome=connect_no_number");
      return res.status(HTTP_CONFLICT).json({ error: "no_active_number" });
    }
    await store.handyFensterOeffnen(tenant);
  } catch (fehler) {
    console.error("[self-service] Handy verbinden nicht gestartet:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, "outcome=connect_opened");
  res.json({ ok: true });
}

async function bestaetigeHandy({ store, audit }, req, res) {
  const { privateNumber } = pruefeKoerper(res, { schema: PRIVATE_NUMBER_KOERPER }, req.body);
  let bestaetigt;
  try {
    bestaetigt = await store.handyBestaetigen(req.tenant.tenantId, privateNumber);
  } catch (fehler) {
    console.error("[self-service] Handy nicht bestätigt:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, `outcome=${bestaetigt ? "confirmed" : "confirm_rejected"}`);
  if (!bestaetigt) return res.status(HTTP_CONFLICT).json({ error: "private_number_not_confirmed" });
  res.json({ ok: true, privateNumber: gekuerzteNummer(privateNumber) });
}

async function entferneHandy({ store, audit }, req, res) {
  try {
    await store.privateNummerLoeschen(req.tenant.tenantId);
  } catch (fehler) {
    console.error("[self-service] eigene Nummer nicht entfernt:", fehler.message);
    audit("self_service_private_number", req, "outcome=not_saved");
    return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "private_number_not_saved" });
  }
  audit("self_service_private_number", req, "outcome=cleared");
  res.json({ ok: true });
}

async function berichtigeEmail({ store, emailBerichtigen, audit }, req, res) {
  const email = KAEUFER_EMAIL.safeParse(pruefeKoerper(res, { schema: KONTO_EMAIL_KOERPER }, req.body).email);
  if (!email.success) return res.status(HTTP_BAD_REQUEST).json({ error: "email_invalid" });
  const { sub, tenantId } = req.tenant;
  try {
    const { customerId } = (await store.aboGelesen(tenantId)).stripe;
    const hindernis = await emailBerichtigen({ sub, tenantId, email: email.data, stripeKunde: customerId });
    audit("self_service_email", req, `tenant=${tenantId} outcome=${hindernis ?? "ok"}`);
    if (hindernis) return res.status(HTTP_CONFLICT).json({ error: hindernis });
    res.json({ email: email.data });
  } catch (fehler) {
    console.error("[self-service] E-Mail nicht berichtigt:", fehler.message);
    res.status(HTTP_BAD_GATEWAY).json({ error: "email_change_failed" });
  }
}

async function zeigeBillingStatus({ config, store }, req, res) {
  const abfrage = pruefeAbfrage(res, { schema: ZUSTAND_ABFRAGE }, req.query);
  if (!abfrage) return;
  const tenant = req.tenant.tenantId;
  const aboLesung = await store.aboGelesen(tenant);
  const nummernsicht = await store.nummernsicht(tenant);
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

async function leseZustand({ config, store }, { tenant, sprache, emailBerichtigbar }) {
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

async function speichereEinstellungen({ store, audit }, req, res) {
  const tenant = req.tenant.tenantId;
  const locked = lockedSelfServiceKeys(req.body);
  if (locked.length) {
    audit("self_service_settings_denied", req, `locked=${locked}`);
    return res.status(HTTP_CONFLICT).json({ error: "country_change_unsupported", remedy: "contact_support" });
  }
  const current = (await store.tenantContext(tenant)).settings;
  const { clean, rejected } = selfServicePatch(req.body || {}, current);
  let ergebnis;
  try {
    ergebnis = await store.updateSettings(tenant, clean);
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
  const abgleichDienste = (req) => ({
    store, billing, config, accounts, sessions, provision, numberProvisioner, nummernFreigabe, auditStore, sipRegistrar, audit, req, mailer,
  });

  router.use(makeAboVerwaltenRoutes({ webAuthPendingMw, adminEmails, store, billing, config, abgleichDienste }));
  router.use(makeMinutenpaketRoute({ webAuthMw, dienste: { store, billing, config }, audit }));

  router.get("/api/self-service/state", webAuthMw, (req, res, next) => {
    zeigeZustand({ config, store, adminEmails }, req, res).catch(next);
  });

  router.post("/api/self-service/settings", webAuthMw, (req, res) =>
    speichereEinstellungen({ store, audit }, req, res),
  );

  router.post("/api/self-service/private-number/connect", webAuthMw, (req, res, next) => {
    verbindeHandy({ store, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/confirm", webAuthMw, (req, res, next) => {
    bestaetigeHandy({ store, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/private-number/remove", webAuthMw, (req, res, next) => {
    entferneHandy({ store, audit }, req, res).catch(next);
  });

  router.post("/api/self-service/konto-email", webAuthPendingMw, (req, res, next) => {
    berichtigeEmail({ store, emailBerichtigen, audit }, req, res).catch(next);
  });

  router.get("/api/self-service/billing/status", webAuthPendingMw, (req, res, next) => {
    zeigeBillingStatus({ config, store }, req, res).catch(next);
  });

  router.use(
    makeKasseRoutes({ billing, config, store, audit, abgleichDienste, emailHatKonto, sessions, accounts, zaehleVersuch }),
  );

  router.use(
    makeKaufRueckkehrRoute({ webAuthPendingMw, store, billing, config, sessions, accounts, audit, abgleichDienste, mandantFuerStripeKunde }),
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
