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
} from "../web-auth.js";
import { makeLoginBremse, makePortalStore } from "../store/portal.js";
import { createPortalRunner as defaultCreatePortalRunner } from "../portal-pool.js";
import { makeAuditStore } from "../audit-store.js";
import { mountCookieConsentLog } from "../cookie-consent-log.js";
import { mountSelfServiceRoutes } from "../self-service-routes.js";
import { createGeteilterRateLimiter, createRateLimiter } from "../middleware.ts";
import { speicherBereiche } from "../store.js";
import { runReleaseReconcile } from "../release-reconcile.ts";
import { numberProvisioning } from "../telephony/registry.ts";
import { PROVIDER } from "../begriffe/nummern-vergabe.ts";
import { elevenlabsNummern } from "../elevenlabs/nummern-port.ts";
import { HTTP_SERVER_ERROR } from "../utils/http.ts";
import { MS_PER_HOUR } from "../utils/timer.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { stripeBilling } from "../billing/stripe.ts";
import { makeStripeWebhookRoute } from "../routes/stripe-webhook.ts";
import { config as globaleConfig, isSelfServiceLive } from "../config.ts";
import { anteiligesLimit } from "../utils/rate-limit-anteil.ts";
import { makeWorkosManagement } from "../workos-management.js";
import { runContractEndCleanupSweep } from "../billing/contract-end-cleanup.ts";
import { runStripeSubscriptionReconcile } from "../billing/stripe-reconcile.ts";
import { makeSmtpMailer } from "../smtp-mail.js";
import { makeBrevoMailer } from "../brevo-mail.js";
import { umhuelleAnbieter } from "../utils/anbieter-messung.ts";
import { mailerKonstruierbar } from "../boot-guard.ts";
import { runCancellationMailSweep } from "../billing/cancellation-mail.ts";
import { scheduleSessionRetention } from "./session-aufbewahrung.ts";
import { zeitplanImProzess } from "../utils/zeitplan-im-prozess.ts";

const limitJeInstanz = () =>
  anteiligesLimit(globaleConfig.safety.rateLimitPerMin, globaleConfig.safety.serverInstanzen);

const RELEASE_RECONCILE_INTERVAL_MS = 6 * MS_PER_HOUR;

const CONTRACT_END_CLEANUP_INTERVAL_MS = 6 * MS_PER_HOUR;

async function scheduleSweep(zeitplan, { name, logTag, intervalMs, ersterLaufAbwarten = false }, sweep) {
  const meldeFehler = (error) => console.error(logTag, error.message);
  const ersterLauf = sweep().catch(meldeFehler);
  if (ersterLaufAbwarten) await ersterLauf;
  await zeitplan.plane(name, intervalMs, { lauf: sweep, beiFehler: meldeFehler });
}

function scheduleReleaseReconcile(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "did-release", logTag: "[did-release]", intervalMs: RELEASE_RECONCILE_INTERVAL_MS, ersterLaufAbwarten: true }, () =>
    runReleaseReconcile({ ...deps, nowMs: jetztMs() }),
  );
}

function scheduleContractEndCleanup(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "contract-end", logTag: "[contract-end]", intervalMs: CONTRACT_END_CLEANUP_INTERVAL_MS }, () => runContractEndCleanupSweep(deps));
}

const CANCELLATION_MAIL_SWEEP_INTERVAL_MS = 6 * MS_PER_HOUR;

function scheduleCancellationMailSweep(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "cancellation-mail", logTag: "[cancellation-mail]", intervalMs: CANCELLATION_MAIL_SWEEP_INTERVAL_MS }, () => runCancellationMailSweep(deps));
}

const STRIPE_RECONCILE_INTERVAL_MS = 6 * MS_PER_HOUR;

function scheduleStripeReconcile(zeitplan, deps) {
  return scheduleSweep(zeitplan, { name: "stripe-reconcile", logTag: "[stripe-reconcile]", intervalMs: STRIPE_RECONCILE_INTERVAL_MS }, () =>
    runStripeSubscriptionReconcile({ ...deps, nowMs: jetztMs() }),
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

function loginBremseMiddleware(portalRunner, config) {
  const { zaehlen } = makeLoginBremse(portalRunner, config.auth.sessionSecret);
  return createGeteilterRateLimiter({ zaehlen, limitPerMin: config.auth.loginRateLimitPerMin });
}

async function anmeldenZeitplaene({ zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, workosManagement, mailer, accounts, stripeWebhookDeps }) {
  await scheduleSessionRetention(portalRunner, zeitplan);
  await scheduleReleaseReconcile(zeitplan, {
    store,
    provisioner: telnyxProvisioner,
    audit: auditStore,
    graceMs: config.provisioning.releaseGraceMs, sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
  });
  await scheduleContractEndCleanup(zeitplan, {
    store,
    numberProvisioner: telnyxProvisioner,
    workos: workosManagement,
    auditStore, sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
  });
  await scheduleCancellationMailSweep(zeitplan, { store, mailer, accounts, config, auditStore });
  if (config.billing.paymentEnabled) {
    await scheduleStripeReconcile(zeitplan, { store, billing: stripeBilling, webhookDeps: { ...stripeWebhookDeps, req: null } });
  }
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
}) {
  const portalRunner = await createPortalRunner();
  const oidc = umhuelleAnbieter("workos", makeOidc(config));
  const accounts = makeAccounts(portalRunner, { defaultCountry: config.provisioning.provisioningCountry });
  const sessions = makeSessions(portalRunner);
  const auditStore = makeAuditStore(portalRunner);
  const telnyxProvisioner = numberProvisioning(PROVIDER.TELNYX);
  const workosManagement = config.auth.workosManagementApiKey
    ? umhuelleAnbieter("workos", makeWorkosManagement(config))
    : null;
  const mailer = selectMailer(config);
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
      postLogoutUrl: config.server.publicUrl + LOGIN_ROUTE,
      devLoginEnabled: config.auth.devLoginEnabled,
      ensureTenant: (tid) => store.ensureTenant(tid),
      bindSub: (sub, tid) => store.bindSubToTenant(sub, tid),
      applyTenantIdentity: makeApplyTenantIdentity(store),
    }),
  );

  app.get("/api/portal/state", webAuthMw, async (req, res) => {
    try {
      const calls = await portalStore.listCalls(req.tenant.tenantId);
      res.json({ tenantId: req.tenant.tenantId, calls });
    } catch (e) {
      console.error("[portal] state", e.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  });

  app.use(makeAdminRoutes({ accounts, sessions, audit: auditStore, webAuthMw, adminMw, store }));

  mountCookieConsentLog({ app, runner: portalRunner });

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
        workos: workosManagement,
        sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
      }),
    );
  }

  const stripeWebhookDeps = {
    store, accounts, sessions, audit, provision, billing: stripeBilling,
    numberProvisioner: telnyxProvisioner,
    workos: workosManagement,
    auditStore, sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
  };
  app.post(stripeWebhookPath, createRateLimiter(limitJeInstanz()), makeStripeWebhookRoute({ config, messaging, ...stripeWebhookDeps }));

  console.log("[boot] Web-Login aktiv");

  const zeitplaeneAnmelden = () =>
    anmeldenZeitplaene({ zeitplan, portalRunner, store, config, telnyxProvisioner, auditStore, workosManagement, mailer, accounts, stripeWebhookDeps });

  return { webAuthMw, adminMw, accounts, auditStore, zeitplaeneAnmelden };
}
