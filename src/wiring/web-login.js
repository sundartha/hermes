import { z } from "zod";
import {
  jetztDatum,
  createGeteilterRateLimiter,
  fehlerText,
  HTTP_SERVER_ERROR,
  imHintergrund,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  umhuelleAnbieter,
  zeitplanImProzess,
} from "../utils/eingang.ts";
import { numberProvisioning } from "../telephony/registry.ts";
import { PROVIDER } from "../begriffe/eingang.ts";
import {
  stripeBilling,
  makeStripeWebhookRoute,
  runContractEndCleanupSweep,
  runKontoLoeschLauf,
  runOffeneKundenLauf,
  runStuendlicherAbgleich,
  verarbeiteKunde,
  mountWiderruf,
  kundenmailEintragen,
  kundenmailLauf,
  makeKundenmailAblage,
  seitenSprache,
  kundenzustandAus,
  nacheinanderJeSchluessel,
  tarifZuPreis,
} from "../billing/eingang.ts";
import { config as globaleConfig, isSelfServiceLive, mailerKonstruierbar } from "../config.ts";
import { makeSmtpMailer, makeBrevoMailer } from "../betrieb/eingang.ts";
import {
  adminOnly,
  bezahlseitenPfad,
  createPortalRunner as defaultCreatePortalRunner,
  LOGIN_ROUTE,
  makeAccounts,
  makeAdminRoutes,
  makeAuditStore,
  makeEmailBerichtigen,
  makeEmailHatKonto,
  makeFeedbackAnnahme,
  makeKaufKonto,
  makeLoginBremse,
  makeOidc,
  makePortalStore,
  makeSessions,
  makeWebAuthRoutes,
  makeWorkosManagement,
  mountCookieConsentLog,
  mountKundenwunsch,
  mountSelfServiceRoutes,
  nurEingetragene,
  scheduleSessionRetention,
  webAuth,
  webAuthAllowPending,
} from "../kundenkonto/eingang.ts";

function verdrahteWiderruf({ app, runner, store, mailer, webAuthPendingMw, zaehleVersuch }) {
  return mountWiderruf({
    app,
    runner,
    store,
    mailer,
    webAuthPendingMw,
    abrufeJeMinute: globaleConfig.safety.rateLimitPerMin,
    zaehleVersuch,
  });
}

const CONTRACT_END_CLEANUP_INTERVAL_STUNDEN = 6;
const CONTRACT_END_CLEANUP_INTERVAL_MS = CONTRACT_END_CLEANUP_INTERVAL_STUNDEN * MS_PER_HOUR;

const meldeSweepFehler = (logTag) => (error) => {
  console.error(logTag, fehlerText(error));
};

async function scheduleSweep(zeitplan, { name, logTag, intervalMs }, sweep) {
  await zeitplan.plane(name, intervalMs, { lauf: sweep, beiFehler: meldeSweepFehler(logTag) });
}

function scheduleContractEndCleanup(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "contract-end", logTag: "[contract-end]", intervalMs: CONTRACT_END_CLEANUP_INTERVAL_MS }, () => runContractEndCleanupSweep(deps));
}

const ABGLEICH_INTERVAL_MS = MS_PER_HOUR;

function scheduleAbgleich(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "abgleich", logTag: "[abgleich]", intervalMs: ABGLEICH_INTERVAL_MS }, () =>
    runStuendlicherAbgleich(deps),
  );
}

const WIDERRUF_INTERVAL_MINUTEN = 15;
const WIDERRUF_INTERVAL_MS = WIDERRUF_INTERVAL_MINUTEN * MS_PER_MINUTE;

function scheduleWiderruf(zeitplan, nachlauf) {
  return scheduleSweep(zeitplan, { name: "widerruf", logTag: "[widerruf]", intervalMs: WIDERRUF_INTERVAL_MS }, nachlauf);
}

const KUNDENMAIL_INTERVAL_MS = MS_PER_MINUTE;

function scheduleKundenmail(zeitplan, dienste) {
  return scheduleSweep(zeitplan, { name: "kundenmail", logTag: "[kundenmail]", intervalMs: KUNDENMAIL_INTERVAL_MS }, () => kundenmailLauf(dienste));
}

const STRIPE_OFFEN_INTERVAL_MS = MS_PER_MINUTE;
const STRIPE_OFFEN_LOG = "[stripe-offen]";

function scheduleStripeOffen(zeitplan, dienste) {
  const lauf = () => runOffeneKundenLauf(dienste);
  imHintergrund(lauf, meldeSweepFehler(STRIPE_OFFEN_LOG));
  return scheduleSweep(zeitplan, { name: "stripe-offen", logTag: STRIPE_OFFEN_LOG, intervalMs: STRIPE_OFFEN_INTERVAL_MS }, lauf);
}

const KUNDENWUNSCH_INTERVAL_MS = MS_PER_DAY;

function scheduleKundenwunsch(zeitplan, loescheAbgelaufene) {
  return scheduleSweep(zeitplan, { name: "kundenwunsch", logTag: "[kundenwunsch]", intervalMs: KUNDENWUNSCH_INTERVAL_MS }, loescheAbgelaufene);
}

const COOKIE_PROTOKOLL_INTERVAL_MS = MS_PER_DAY;

function scheduleCookieProtokoll(zeitplan, loescheAbgelaufene) {
  return scheduleSweep(zeitplan, { name: "cookie-protokoll", logTag: "[cookie-consent]", intervalMs: COOKIE_PROTOKOLL_INTERVAL_MS }, loescheAbgelaufene);
}

const KONTO_LOESCHEN_INTERVAL_MS = MS_PER_DAY;

function scheduleKontoLoeschen(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "konto-loeschen", logTag: "[konto-loeschen]", intervalMs: KONTO_LOESCHEN_INTERVAL_MS }, () => runKontoLoeschLauf(deps));
}

const NUMMERN_ABGLEICH_INTERVAL_MS = MS_PER_DAY;

function scheduleNummernAbgleich(zeitplan, deps, nummern) {
  return scheduleSweep(
    zeitplan,
    { name: "abgleich-nummern", logTag: "[abgleich-nummern]", intervalMs: NUMMERN_ABGLEICH_INTERVAL_MS },
    async () => {
      if (!nummern?.abgleich) {
        console.warn("[abgleich-nummern] kein Abgleich injiziert - Lauf uebersprungen");
        return;
      }
      return nummern.abgleich(deps);
    },
  );
}

export function selectMailer(
  config,
  { _makeBrevoMailer = makeBrevoMailer, _makeSmtpMailer = makeSmtpMailer } = {},
) {
  if (!mailerKonstruierbar(config.mail)) return null;
  if (config.mail.brevoApiKey) return umhuelleAnbieter("brevo", _makeBrevoMailer(config));
  return _makeSmtpMailer(config);
}

function willkommenVormerken(client, { tenantId, sprache }) {
  const jetzt = jetztDatum();
  return kundenmailEintragen(client, {
    anlass: "willkommen",
    tenantId,
    aboKennung: tenantId,
    sprache: seitenSprache(sprache),
    planSlug: null,
    vertragsschlussAt: jetzt,
    daten: {},
    freigeben: true,
    jetzt,
  });
}

function makeApplyTenantIdentity(store) {
  return async (tenantId, identity) => {
    try {
      await store.identitaetSetzenFallsLeer(tenantId, identity);
    } catch (error) {
      console.error("[web-auth] applyTenantIdentity fehlgeschlagen:", fehlerText(error));
    }
  };
}

function verdrahteKauf({ store, accounts, config, sendeVorfall }) {
  const workos = umhuelleAnbieter("workos", makeWorkosManagement(config));
  const applyTenantIdentity = makeApplyTenantIdentity(store);
  const abrechnung = { kundenzustandAus, nacheinanderJeSchluessel, tarifZuPreis };
  const alarm = ({ schluessel, meldezeile, anlass = "kauf-konto" }) =>
    sendeVorfall({ adresse: config.billing.betterstackAlertUrl, anlass, schluessel, status: "alert", meldezeile });
  const mandantFuerStripeKunde = makeKaufKonto({ store, billing: stripeBilling, abrechnung, accounts, workos, config, applyTenantIdentity, alarm });
  const emailDienste = {
    emailHatKonto: makeEmailHatKonto({ accounts, workos }),
    emailBerichtigen: makeEmailBerichtigen({ accounts, workos, billing: stripeBilling, store, abrechnung }),
  };
  return { workos, applyTenantIdentity, mandantFuerStripeKunde, emailDienste, alarm };
}

function mountLoginBremse({ app, runner, config }) {
  const { zaehlen } = makeLoginBremse(runner, config.auth.sessionSecret);
  app.use("/auth", createGeteilterRateLimiter({ zaehlen, zweck: "login", limit: config.auth.loginRateLimitPerMin }));
  return zaehlen;
}

async function anmeldenZeitplaene({ alarmieren, zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, wuenscheAufraeumen, cookieProtokollAufraeumen, workos, offeneKunden }) {
  await scheduleSessionRetention(portalRunner, zeitplan);
  await scheduleWiderruf(zeitplan, widerrufNachlauf);
  await scheduleKundenwunsch(zeitplan, wuenscheAufraeumen);
  await scheduleCookieProtokoll(zeitplan, cookieProtokollAufraeumen);
  await scheduleKundenmail(zeitplan, { ablage: makeKundenmailAblage(portalRunner), mailer, accounts, alarmieren });
  await scheduleContractEndCleanup(zeitplan, {
    store,
    numberProvisioner: telnyxProvisioner,
    nummernFreigabe: nummern?.freigabe,
    auditStore, sipRegistrar: nummern?.sipRegistrar,
  });
  await scheduleAbgleich(zeitplan, { store, billing: stripeBilling, abgleichDeps: { ...stripeWebhookDeps, config, req: null }, ...abgleich });
  await scheduleStripeOffen(zeitplan, offeneKunden);
  await scheduleKontoLoeschen(zeitplan, { store, billing: stripeBilling, config, workos, auditStore });
  await scheduleNummernAbgleich(zeitplan, {
    store,
    provision: abgleich.provision,
    numberProvisioner: telnyxProvisioner,
    auditStore,
    eigeneVerbindung: () => globaleConfig.telephony.telnyxConnectionId,
    loeschenFreigegeben: () => globaleConfig.provisioning.nummernOhneKontoLoeschen,
  }, nummern);
}

const ANGEMELDET = z.object({ tenant: z.object({ tenantId: z.string() }) });

async function zeigePortalstand(portalStore, req, res) {
  try {
    const { tenantId } = ANGEMELDET.parse(req).tenant;
    const calls = await portalStore.listCalls(tenantId);
    res.json({ tenantId, calls });
  } catch (fehler) {
    console.error("[portal] state", fehlerText(fehler));
    res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
  }
}

function mountPortalState({ app, webAuthMw, portalStore }) {
  app.get("/api/portal/state", webAuthMw, (req, res, next) => {
    zeigePortalstand(portalStore, req, res).catch(next);
  });
}

function mountStripeKunden(app, pfad, dienste) {
  const nimmMeldungAn = makeStripeWebhookRoute(dienste);
  app.post(pfad, (req, res, next) => {
    nimmMeldungAn(req, res).catch(next);
  });
  return (kunde) => verarbeiteKunde(dienste, kunde);
}

function anmeldeSperren({ config, sessions, accounts }) {
  const { sessionSecret: secret, adminEmails } = config.auth;
  return {
    webAuthMw: webAuth({ secret, sessions, accounts }),
    webAuthPendingMw: webAuthAllowPending({ secret, sessions, accounts }),
    adminMw: adminOnly({ adminEmails }),
    eingetragenMw: nurEingetragene({ adminEmails }),
  };
}

export async function wireWebLogin({
  app,
  config,
  store,
  audit,
  provision,
  zeitplan = zeitplanImProzess,
  createPortalRunner = defaultCreatePortalRunner,
  stripeWebhookPath,
  appPath,
  messaging,
  sendeAlarm,
  sendeVorfall,
  nummern,
  reiheStripeKundeEin,
}) {
  const portalRunner = await createPortalRunner();
  const oidc = umhuelleAnbieter("workos", makeOidc(config));
  const accounts = makeAccounts(portalRunner, { defaultCountry: config.provisioning.provisioningCountry, willkommenVormerken });
  const sessions = makeSessions(portalRunner);
  const auditStore = makeAuditStore(portalRunner);
  const telnyxProvisioner = numberProvisioning(PROVIDER.TELNYX);
  const mailer = selectMailer(config);
  const { workos, applyTenantIdentity, mandantFuerStripeKunde, emailDienste, alarm } = verdrahteKauf({ store, accounts, config, sendeVorfall });
  const { webAuthMw, webAuthPendingMw, adminMw, eingetragenMw } = anmeldeSperren({ config, sessions, accounts });

  const zaehleVersuch = mountLoginBremse({ app, runner: portalRunner, config });
  app.use(
    makeWebAuthRoutes({
      secret: config.auth.sessionSecret,
      redirectUri: config.server.publicUrl + "/auth/callback",
      ttlSeconds: config.auth.sessionTtlSeconds,
      loginCookieTtlSeconds: config.auth.loginCookieTtlSeconds,
      oidc,
      accounts,
      sessions,
      audit: auditStore,
      postLoginPath: config.server.webDistDir ? appPath : undefined,
      bezahlPfad: config.server.webDistDir ? bezahlseitenPfad : undefined,
      postLogoutUrl: config.server.publicUrl + LOGIN_ROUTE,
      devLoginEnabled: config.auth.devLoginEnabled,
      applyTenantIdentity,
    }),
  );

  mountPortalState({ app, webAuthMw, portalStore: makePortalStore(portalRunner) });

  app.use(makeAdminRoutes({ accounts, sessions, audit: auditStore, webAuthMw, adminMw, store }));

  const cookieProtokollAufraeumen = mountCookieConsentLog({ app, runner: portalRunner });
  const widerrufNachlauf = verdrahteWiderruf({ app, runner: portalRunner, store, mailer, webAuthPendingMw, zaehleVersuch });
  const wuenscheAufraeumen = mountKundenwunsch({
    app,
    runner: portalRunner,
    mailer,
    publicUrl: config.server.publicUrl,
    zaehleVersuch,
    operatorAuth: { webAuthMw: webAuthPendingMw, adminMw: eingetragenMw },
  });
  const feedbackAnnahme = makeFeedbackAnnahme({ runner: portalRunner, accounts, mailer, publicUrl: config.server.publicUrl, zaehleVersuch });

  if (isSelfServiceLive(config)) {
    app.use(
      mountSelfServiceRoutes({
        store,
        webAuthMw,
        webAuthPendingMw,
        audit,
        config,
        billing: stripeBilling,
        accounts,
        provision,
        auditStore,
        sessions,
        zaehleVersuch,
        numberProvisioner: telnyxProvisioner,
        nummernFreigabe: nummern?.freigabe,
        sipRegistrar: nummern?.sipRegistrar,
        mandantFuerStripeKunde,
        adminEmails: config.auth.adminEmails,
        ...emailDienste,
      }),
    );
  }

  const stripeWebhookDeps = {
    store, accounts, sessions, audit, provision, billing: stripeBilling, mailer,
    numberProvisioner: telnyxProvisioner,
    nummernFreigabe: nummern?.freigabe,
    auditStore, sipRegistrar: nummern?.sipRegistrar,
    mandantFuerStripeKunde,
  };
  const verarbeiteStripeKunde = mountStripeKunden(app, stripeWebhookPath, { config, messaging, sendeAlarm, reiheStripeKundeEin, ...stripeWebhookDeps });

  console.log("[boot] Web-Login aktiv");

  const abgleich = {
    mandantFuerStripeKunde,
    provision,
  };
  const zeitplaeneAnmelden = () =>
    anmeldenZeitplaene({
      alarmieren: (meldung) => {
        sendeAlarm({ messaging, config, store, ...meldung, logTag: "kundenmail", jetzt: () => jetztDatum() });
      },
      zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, wuenscheAufraeumen, cookieProtokollAufraeumen, workos, offeneKunden: { stripeAbgleich: store.stripeAbgleich, reiheEin: reiheStripeKundeEin, alarm } });

  return { webAuthMw, adminMw, accounts, auditStore, zeitplaeneAnmelden, verarbeiteStripeKunde, feedbackAnnahme };
}
