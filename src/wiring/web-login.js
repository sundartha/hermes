import { jetztDatum } from "../utils/zeitquelle.ts";
import {
  makeWebAuthRoutes,
  makeAdminRoutes,
  makeOidc,
  makeAccounts,
  makeSessions,
  webAuth,
  webAuthAllowPending,
  adminOnly,
  LOGIN_ROUTE,
} from "../kundenkonto/web-auth.js";
import { bezahlseitenPfad } from "../kundenkonto/portal-paths.js";
import { createPortalRunner as defaultCreatePortalRunner } from "../kundenkonto/portal-pool.js";
import { makeAuditStore } from "../audit-store.js";
import { mountCookieConsentLog } from "../kundenkonto/cookie-consent-log.js";
import { mountSelfServiceRoutes } from "../kundenkonto/routen/self-service-routes.js";
import { createGeteilterRateLimiter, createRateLimiter } from "../middleware.ts";
import { makeKundenmailAblage, makeLoginBremse, makePortalStore, speicherBereiche } from "../store.js";
import { numberProvisioning } from "../telephony/registry.ts";
import { PROVIDER } from "../begriffe/nummern-vergabe.ts";
import { HTTP_SERVER_ERROR } from "../utils/http.ts";
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "../utils/timer.ts";
import {
  stripeBilling,
  makeStripeWebhookRoute,
  runContractEndCleanupSweep,
  runKontoLoeschLauf,
  runStuendlicherAbgleich,
  runCancellationMailSweep,
  mountWiderruf,
  kundenmailLauf,
  seitenSprache,
  kundenzustandAus,
  nacheinanderJeSchluessel,
  tarifZuPreis,
} from "../billing/eingang.ts";
import { config as globaleConfig, isSelfServiceLive } from "../config.ts";
import { anteiligesLimit } from "../utils/rate-limit-anteil.ts";
import { makeSmtpMailer, makeBrevoMailer } from "../betrieb/eingang.ts";
import { makeKaufKonto, makeWorkosManagement } from "../kundenkonto/eingang.ts";
import { umhuelleAnbieter } from "../utils/anbieter-messung.ts";
import { mailerKonstruierbar } from "../boot-guard.ts";
import { scheduleSessionRetention } from "../kundenkonto/session-aufbewahrung.ts";
import { zeitplanImProzess } from "../utils/zeitplan-im-prozess.ts";

const limitJeInstanz = () =>
  anteiligesLimit(globaleConfig.safety.rateLimitPerMin, globaleConfig.safety.serverInstanzen);

const WIDERRUF_VERSUCHE_JE_FENSTER = 10;

function verdrahteWiderruf({ app, runner, store, mailer, webAuthPendingMw }) {
  return mountWiderruf({
    app,
    runner,
    store,
    mailer,
    webAuthPendingMw,
    abrufeJeMinute: limitJeInstanz(),
    versucheJeFenster: anteiligesLimit(WIDERRUF_VERSUCHE_JE_FENSTER, globaleConfig.safety.serverInstanzen),
  });
}

const CONTRACT_END_CLEANUP_INTERVAL_MS = 6 * MS_PER_HOUR;

async function scheduleSweep(zeitplan, { name, logTag, intervalMs, ersterLaufAbwarten = false, ersterLauf: sofort = true }, sweep) {
  const meldeFehler = (error) => console.error(logTag, error.message);
  const ersterLauf = sofort ? sweep().catch(meldeFehler) : null;
  if (ersterLaufAbwarten) await ersterLauf;
  await zeitplan.plane(name, intervalMs, { lauf: sweep, beiFehler: meldeFehler });
}

function scheduleContractEndCleanup(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "contract-end", logTag: "[contract-end]", intervalMs: CONTRACT_END_CLEANUP_INTERVAL_MS }, () => runContractEndCleanupSweep(deps));
}

const CANCELLATION_MAIL_SWEEP_INTERVAL_MS = 6 * MS_PER_HOUR;

function scheduleCancellationMailSweep(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "cancellation-mail", logTag: "[cancellation-mail]", intervalMs: CANCELLATION_MAIL_SWEEP_INTERVAL_MS }, () => runCancellationMailSweep(deps));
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

const KONTO_LOESCHEN_INTERVAL_MS = MS_PER_DAY;

function scheduleKontoLoeschen(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "konto-loeschen", logTag: "[konto-loeschen]", intervalMs: KONTO_LOESCHEN_INTERVAL_MS, ersterLauf: false }, () => runKontoLoeschLauf(deps));
}

const NUMMERN_ABGLEICH_INTERVAL_MS = MS_PER_DAY;

function scheduleNummernAbgleich(zeitplan, deps, nummern) {
  return scheduleSweep(
    zeitplan,
    { name: "abgleich-nummern", logTag: "[abgleich-nummern]", intervalMs: NUMMERN_ABGLEICH_INTERVAL_MS, ersterLauf: false },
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
  return makeKundenmailAblage({ withClient: (arbeit) => arbeit(client) }).vormerken({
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
  const bereiche = speicherBereiche(store);
  return async (tenantId, identity) => {
    try {
      await bereiche.mandantProfil.identitaetSetzen(tenantId, identity);
    } catch (error) {
      console.error("[web-auth] applyTenantIdentity fehlgeschlagen:", error.message);
    }
  };
}

function verdrahteKauf({ store, accounts, config, sendeVorfall }) {
  const workos = umhuelleAnbieter("workos", makeWorkosManagement(config));
  const applyTenantIdentity = makeApplyTenantIdentity(store);
  const abrechnung = { kundenzustandAus, nacheinanderJeSchluessel, tarifZuPreis };
  const alarm = ({ schluessel, meldezeile }) =>
    sendeVorfall({ adresse: config.billing.betterstackAlertUrl, anlass: "kauf-konto", schluessel, status: "alert", meldezeile });
  const mandantFuerStripeKunde = makeKaufKonto({ store, billing: stripeBilling, abrechnung, accounts, workos, config, applyTenantIdentity, alarm });
  return { workos, applyTenantIdentity, mandantFuerStripeKunde };
}

function loginBremseMiddleware(portalRunner, config) {
  const { zaehlen } = makeLoginBremse(portalRunner, config.auth.sessionSecret);
  return createGeteilterRateLimiter({ zaehlen, limitPerMin: config.auth.loginRateLimitPerMin });
}

async function anmeldenZeitplaene({ alarmieren, zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, workos }) {
  await scheduleSessionRetention(portalRunner, zeitplan);
  await scheduleWiderruf(zeitplan, widerrufNachlauf);
  await scheduleKundenmail(zeitplan, { ablage: makeKundenmailAblage(portalRunner), mailer, accounts, alarmieren });
  await scheduleContractEndCleanup(zeitplan, {
    store,
    numberProvisioner: telnyxProvisioner,
    nummernFreigabe: nummern?.freigabe,
    auditStore, sipRegistrar: nummern?.sipRegistrar,
  });
  await scheduleCancellationMailSweep(zeitplan, { store, mailer, accounts, config, auditStore });
  await scheduleAbgleich(zeitplan, { store, billing: stripeBilling, abgleichDeps: { ...stripeWebhookDeps, config, req: null }, ...abgleich });
  await scheduleKontoLoeschen(zeitplan, { store, billing: stripeBilling, config, workos, auditStore });
  await scheduleNummernAbgleich(zeitplan, {
    bereiche: abgleich.bereiche,
    provision: abgleich.provision,
    numberProvisioner: telnyxProvisioner,
    auditStore,
    eigeneVerbindung: () => globaleConfig.telephony.telnyxConnectionId,
    loeschenFreigegeben: () => globaleConfig.provisioning.nummernOhneKontoLoeschen,
  }, nummern);
}

function mountPortalState({ app, webAuthMw, portalStore }) {
  app.get("/api/portal/state", webAuthMw, async (req, res) => {
    try {
      const calls = await portalStore.listCalls(req.tenant.tenantId);
      res.json({ tenantId: req.tenant.tenantId, calls });
    } catch (e) {
      console.error("[portal] state", e.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  });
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
  anrufAbschluss,
  nummern,
}) {
  const portalRunner = await createPortalRunner();
  const oidc = umhuelleAnbieter("workos", makeOidc(config));
  const accounts = makeAccounts(portalRunner, { defaultCountry: config.provisioning.provisioningCountry, willkommenVormerken });
  const sessions = makeSessions(portalRunner);
  const auditStore = makeAuditStore(portalRunner);
  const telnyxProvisioner = numberProvisioning(PROVIDER.TELNYX);
  const mailer = selectMailer(config);
  const { workos, applyTenantIdentity, mandantFuerStripeKunde } = verdrahteKauf({ store, accounts, config, sendeVorfall });
  const portalStore = makePortalStore(portalRunner);
  const webAuthMw = webAuth({ secret: config.auth.sessionSecret, sessions, accounts });
  const webAuthPendingMw = webAuthAllowPending({ secret: config.auth.sessionSecret, sessions, accounts });
  const adminMw = adminOnly({ adminEmails: config.auth.adminEmails });

  app.use("/auth", loginBremseMiddleware(portalRunner, config));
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

  mountPortalState({ app, webAuthMw, portalStore });

  app.use(makeAdminRoutes({ accounts, sessions, audit: auditStore, webAuthMw, adminMw, store }));

  mountCookieConsentLog({ app, runner: portalRunner });
  const widerrufNachlauf = verdrahteWiderruf({ app, runner: portalRunner, store, mailer, webAuthPendingMw });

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
        mailer,
        sessions,
        numberProvisioner: telnyxProvisioner,
        nummernFreigabe: nummern?.freigabe,
        sipRegistrar: nummern?.sipRegistrar,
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
  app.post(stripeWebhookPath, createRateLimiter(limitJeInstanz()), makeStripeWebhookRoute({ config, messaging, sendeAlarm, ...stripeWebhookDeps }));

  console.log("[boot] Web-Login aktiv");

  const abgleich = {
    bereiche: speicherBereiche(store),
    mandantFuerStripeKunde,
    provision,
    anrufe: async () => {
      if (anrufAbschluss) await anrufAbschluss.abgleichen({ logger: console, leseGespraech: anrufAbschluss.leseGespraech, wege: { ...anrufAbschluss.wege, store } });
    },
  };
  const zeitplaeneAnmelden = () =>
    anmeldenZeitplaene({
      alarmieren: (alarm) => sendeAlarm({ messaging, config, store, ...alarm, logTag: "kundenmail", jetzt: () => jetztDatum() }),
      zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, mailer, accounts, stripeWebhookDeps, abgleich, nummern, widerrufNachlauf, workos });

  return { webAuthMw, adminMw, accounts, auditStore, zeitplaeneAnmelden };
}
