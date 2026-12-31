import path from "path";
import express from "express";
import {
  securityHeaders,
  keepErrorsOutOfCaches,
  createRateLimiter,
  errorHandler,
  makeFixedWindowCounter,
  RATE_WINDOW_MS,
  RATE_SWEEP_INTERVAL_MS,
  makeHealthzRoutes,
  uebernehmeBesucherAdresse,
  anfrageKennungMiddleware,
  anfrageMessung,
  KEINE_TELEMETRIE,
  HTTP_BAD_REQUEST,
  HTTP_FOUND,
  HTTP_NOT_FOUND,
  HTTP_SERVER_ERROR,
  jetztMs,
} from "./utils/eingang.ts";
import { registerWellKnown } from "./kundenkonto/auth.js";
import { makeMcpDrosseln } from "./mcp/eingang.ts";
import { ELEVENLABS_MELDUNGEN_PATH, OEFFENTLICHER_TARIFKATALOG, KONTAKT_ADRESSE } from "./begriffe/eingang.ts";
import {
  voiceControl,
  webhookEvents,
  inboundSignatureVerifier,
  providerFromHeaders,
} from "./telephony/registry.ts";
import { hangUpAction, billThunk, elevenLabsHangUpAction } from "./anrufe/call-termination.ts";
import { makeVoiceRoutes } from "./anrufe/routen/voice.ts";
import { makeElevenLabsWebhookRoutes } from "./anrufe/routen/webhooks-elevenlabs.ts";
import {
  INIT_FEHLVERSUCHE_PRO_MIN,
  initTokenSchranke,
  istInitWebhookAnfrage,
  makeElevenLabsInitWebhookRoutes,
} from "./anrufe/routen/webhooks-elevenlabs-init.ts";
import { makeElevenLabsMeldungenRoute } from "./anrufe/routen/webhooks-elevenlabs-meldungen.ts";
import { makeConsultRaised, makeOpeningWait } from "./consult/eingang.ts";
import { makeReadRoutes } from "./anrufe/routen/api-read.ts";
import { makeInboxRoutes } from "./routes/api-inbox.ts";
import { makeBillingRoutes } from "./routes/api-billing.ts";
import { makeCallRoutes } from "./anrufe/routen/api-calls.ts";
import { makeFeedbackRoutes } from "./kundenkonto/eingang.ts";
import { makeOnboardRoutes } from "./kundenkonto/routen/api-onboard.js";
import { makeDeployInfoRoutes } from "./routes/api-deploy-info.js";
import { sendBootstrapAlertSms, sendeVorfall } from "./anrufe/eingang.ts";
import { makeInternAnrufeLaufendRoutes } from "./routes/intern-anrufe-laufend.js";
import { makeInternAnrufpauseRoutes } from "./routes/intern-anrufpause.js";
import { makeInternStatusRoutes } from "./routes/intern-status.js";
import { makeMcpRoutes } from "./mcp/routen/mcp.js";
import { bearerAbgewiesen } from "./routes/bearer-schluessel.js";
import { makeInternProbeMcpRoutes } from "./mcp/routen/intern-probe-mcp.js";
import { wireWebLogin } from "./wiring/web-login.js";
import { guardedBoot } from "./config.ts";
import {
  isTrustedLocalCaller,
  internalIdentity,
  OWNER_ID,
  tenantOwnsCall,
} from "./kundenkonto/request-tenant.js";
import { makeAntwortdauerMiddleware } from "./anrufe/antwortdauer.ts";
import { OFFENE_WEICHE } from "./abschaltweiche.js";
import { APP_PATH, LEGACY_PORTAL_PATH, LOGIN_ALIAS_PATHS, APP_ALIAS_PATHS } from "./kundenkonto/portal-paths.js";
import { makeMinutenverbrauchRoutes } from "./billing/eingang.ts";
import { elevenlabsNummern, nummernFreigabe, runNummernAbgleich } from "./nummern/eingang.ts";

const BODY_LIMIT = "100kb";
const ELEVENLABS_MELDUNG_LIMIT = "5mb";
const LOGIN_PATH = "/auth/login";
const STRIPE_WEBHOOK_PATH = "/webhooks/stripe";
const VOICE_PATH_PREFIX = "/voice";
const WEBHOOKS_PATH_PREFIX = "/webhooks/";
const OHNE_GRENZE_JE_ADRESSE = [VOICE_PATH_PREFIX, WEBHOOKS_PATH_PREFIX];
const isMcpPost = (req) => req.method === "POST" && req.path === "/mcp";
const hatEigenenParser = (req) => isMcpPost(req) || (req.method === "POST" && req.path === ELEVENLABS_MELDUNGEN_PATH);
const INSTANZ_KOPF = "x-hermes-instanz";
const OPENAI_CHALLENGE_PATH = "/.well-known/openai-apps-challenge";
export const SECURITY_TXT_PATH = "/.well-known/security.txt";
export const SECURITY_CONTACT = `mailto:${KONTAKT_ADRESSE}`;
export const SECURITY_TXT_EXPIRES = "2027-09-01T00:00:00.000Z";
export const SECURITY_TXT_BODY =
  `Contact: ${SECURITY_CONTACT}\n` + `Expires: ${SECURITY_TXT_EXPIRES}\n` + `Preferred-Languages: de, en\n`;
const captureRawBody = (req, _res, buf) => {
  if (req.path.startsWith(VOICE_PATH_PREFIX) || req.path === STRIPE_WEBHOOK_PATH)
    Object.assign(req, { rawBody: buf });
};

const nenneInstanz = (instanz) => (_req, res, next) => {
  res.set(INSTANZ_KOPF, instanz);
  next();
};

const isClientError = (err) => err?.status >= HTTP_BAD_REQUEST && err.status < HTTP_SERVER_ERROR;

function respondToParserError(err, res, next) {
  if (!err) return next();
  if (!isClientError(err)) return next(err);
  res.status(err.status).json({ error: err.type ? err.type.replaceAll(".", "_") : "bad_request" });
}

function logRejectedVoiceBody(err, req) {
  if (!isClientError(err) || !req.path.startsWith(VOICE_PATH_PREFIX)) return;
  console.log(`[voice] body_abgelehnt status=${err.status} typ=${err.type || "unbekannt"}`);
}

const withParserErrors = (parser) => (req, res, next) =>
  parser(req, res, (err) => {
    logRejectedVoiceBody(err, req);
    respondToParserError(err, res, next);
  });

function makeInitTokenSchranke(config) {
  const zaehler = makeFixedWindowCounter({
    windowMs: RATE_WINDOW_MS,
    limit: INIT_FEHLVERSUCHE_PRO_MIN,
    sweepMs: RATE_SWEEP_INTERVAL_MS,
  });
  return initTokenSchranke({ config, zaehler });
}

export function installGlobalMiddleware({
  app,
  config,
  telemetrie = KEINE_TELEMETRIE,
  abschaltweiche = OFFENE_WEICHE,
}) {
  app.use(uebernehmeBesucherAdresse);
  app.use(anfrageKennungMiddleware);
  app.use(anfrageMessung(telemetrie));
  app.use(securityHeaders);
  app.use(keepErrorsOutOfCaches);
  app.use("/mcp", nenneInstanz(config.telemetry?.telemetryInstanceId));
  app.use(abschaltweiche);
  app.use(VOICE_PATH_PREFIX, makeAntwortdauerMiddleware(jetztMs));

  const rateLimiter = createRateLimiter(config.safety.rateLimitPerMin);
  const initSchranke = makeInitTokenSchranke(config);
  app.use((req, res, next) => {
    if (istInitWebhookAnfrage(req)) return initSchranke(req, res, next);
    if (isMcpPost(req)) return next();
    if (OHNE_GRENZE_JE_ADRESSE.some((anfang) => req.path.startsWith(anfang)) || isTrustedLocalCaller(req)) return next();
    rateLimiter(req, res, next);
  });

  const urlencodedParser = withParserErrors(
    express.urlencoded({ extended: false, limit: BODY_LIMIT, verify: captureRawBody }),
  );
  const jsonParser = withParserErrors(
    express.json({ limit: BODY_LIMIT, verify: captureRawBody }),
  );
  app.use((req, res, next) => (hatEigenenParser(req) ? next() : urlencodedParser(req, res, next)));
  app.use((req, res, next) => (hatEigenenParser(req) ? next() : jsonParser(req, res, next)));

  const mcpDrosseln = makeMcpDrosseln({ limitPerMin: config.safety.rateLimitPerMin });

  return { mcpDrosseln, mcpBodyParsers: [urlencodedParser, jsonParser] };
}

function registerInternRoutes({ app, config, store, texte, healthzOptionen = {} }) {
  app.use(makeInternAnrufeLaufendRoutes({ config, store }));
  app.use(makeInternAnrufpauseRoutes({ config, store }));
  app.use(makeInternStatusRoutes({ config, store, fruehwarnung: healthzOptionen.fruehwarnung }));
  app.use(makeInternProbeMcpRoutes({ config, store, bearerAbgewiesen, texte }));
}

export function registerPublicRoutes({ app, config, store, minutenverbrauch, healthzOptionen = {} }) {
  app.use(makeHealthzRoutes({ config, poolZustand: store.poolZustand, ...healthzOptionen }));

  app.get(SECURITY_TXT_PATH, (_req, res) => res.type("text/plain").send(SECURITY_TXT_BODY));

  app.get("/api/plans", (_req, res) => res.json(OEFFENTLICHER_TARIFKATALOG));

  app.use(makeMinutenverbrauchRoutes(minutenverbrauch));

  app.get(OPENAI_CHALLENGE_PATH, (_req, res) => {
    const token = config.server.openaiAppsChallengeToken;
    if (!token) return res.status(HTTP_NOT_FOUND).end();
    res.type("text/plain").send(token);
  });

  registerWellKnown(app);

  if (!config.server.webDistDir) {
    app.get("/", (_req, res) => res.redirect(HTTP_FOUND, LOGIN_PATH));
  }
}

export function registerPathRedirects({ app }) {
  const umleitungAuf = (ziel) => (_req, res) => res.redirect(HTTP_FOUND, ziel);
  for (const pfad of LOGIN_ALIAS_PATHS) app.get(pfad, umleitungAuf(LOGIN_PATH));
  for (const pfad of APP_ALIAS_PATHS) app.get(pfad, umleitungAuf(APP_PATH));
}

const ASTRO_ASSET_DIR = "_astro";
const HTML_SUFFIX = ".html";
const FONT_SUFFIX = ".woff2";
const ONE_YEAR_SECONDS = 31_536_000;
const IMMUTABLE_CACHE_CONTROL = `public, max-age=${ONE_YEAR_SECONDS}, immutable`;
const UNTIL_NEXT_DEPLOY_CACHE_CONTROL = `public, max-age=0, s-maxage=${ONE_YEAR_SECONDS}`;
const HTML_CACHE_CONTROL = "no-cache";

function cacheControlForStaticFile(filePath, astroDirPrefix) {
  if (filePath.endsWith(HTML_SUFFIX)) return HTML_CACHE_CONTROL;
  if (filePath.startsWith(astroDirPrefix)) return IMMUTABLE_CACHE_CONTROL;
  return UNTIL_NEXT_DEPLOY_CACHE_CONTROL;
}

export function registerStaticServing({ app, config }) {
  const astroDirPrefix = path.join(config.server.webDistDir, ASTRO_ASSET_DIR) + path.sep;
  const setHeaders = (res, filePath) => {
    res.set("Cache-Control", cacheControlForStaticFile(filePath, astroDirPrefix));
    if (filePath.endsWith(FONT_SUFFIX)) res.set("Access-Control-Allow-Origin", "*");
  };
  if (config.server.webDistDir) {
    app.get(LEGACY_PORTAL_PATH, (req, res) => {
      const queryAt = req.originalUrl.indexOf("?");
      const search = queryAt === -1 ? "" : req.originalUrl.slice(queryAt);
      res.redirect(HTTP_FOUND, APP_PATH + search);
    });
    app.use(express.static(config.server.webDistDir, { extensions: ["html"], setHeaders }));
    app.get("/app/*", (_req, res) => res.sendFile(path.join(config.server.webDistDir, "app", "index.html")));
  }
  app.use(express.static(config.server.publicDir, { setHeaders }));
}

export function registerApiRoutes({ app, deps, operatorAuth }) {
  const {
    config,
    store,
    audit,
    callFinish,
    lifecycle,
    provisioning,
    outboundGates,
    callQuotaDenial,
    requestTenant,
    requireTenant,
    mandantAufloesen,
    consultDelivery,
    elevenLabsOutbound,
    anrufstartVerdrahtung,
    abschaltweiche,
    vorspannErzeuger,
    vorspannAblauf,
    auflegen,
    mcpDrosseln,
    mcpBodyParsers,
    texte,
    abrechnungsverfolgung,
  } = deps;
  const { terminateAndBillCall } = abrechnungsverfolgung;

  app.use("/api", mandantAufloesen);


  app.use(
    makeCallRoutes({
      store,
      leitungsplaetze: store.leitungsplaetze,
      config,
      audit,
      outboundGates,
      callQuotaDenial,
      voiceControl,
      auflegen,
      erzeugeVorspann: vorspannErzeuger,
      vorspannAblauf,
      anrufBeauftragung: elevenLabsOutbound?.anrufBeauftragung,
      terminateAndBillCall,
      hangUpAction,
      elevenLabsHangUpAction,
      endActiveCall: elevenLabsOutbound?.endActiveCall,
      billThunk,
      finishCall: callFinish.finishCall,
      arm: {
        armMaxDurationTimer: lifecycle.armMaxDurationTimer,
      },
      anrufstart: {
        einreihen: provisioning?.reiheAnrufstartEin,
        macheAuftrag: elevenLabsOutbound?.macheAnrufstartAuftrag,
        verdrahtung: anrufstartVerdrahtung,
        abschaltend: abschaltweiche?.laeuft,
      },
      tenant: { requestTenant, requireTenant, tenantOwnsCall },
      consultDelivery,
      internalIdentity,
      OWNER_ID,
    }),
  );

  app.use(
    makeReadRoutes({
      store,
      config,
      audit,
      neuerBegrenzer: () => createRateLimiter(config.safety.rateLimitPerMin, { schluessel: requestTenant }),
      tenant: { requestTenant, requireTenant, tenantOwnsCall },
      ergebnisseIn: texte.ergebnisseIn,
    }),
  );

  app.use(
    makeInboxRoutes({
      store,
      ergebnisseIn: texte.ergebnisseIn,
      audit,
      tenant: { requireTenant },
    }),
  );

  app.use(makeFeedbackRoutes({ annahme: operatorAuth?.feedbackAnnahme, tenant: { requestTenant, requireTenant } }));

  app.use(
    makeBillingRoutes({
      config,
      store,
      operatorAuth,
    }),
  );

  app.use(makeOnboardRoutes({ store, config, audit, provisioning, operatorAuth }));

  app.use(makeDeployInfoRoutes({ config, operatorAuth }));

  app.use(
    makeMcpRoutes({ config, store, requestTenant, mandantAufloesen, mcpDrosseln, bodyParsers: mcpBodyParsers, texte }),
  );
}

function pruefePflichtabhaengigkeiten(deps) {
  if (!deps.texte) throw new Error("buildApp: deps.texte (Texterzeugung aus start) fehlt");
  if (!deps.abrechnungsverfolgung) throw new Error("buildApp: deps.abrechnungsverfolgung (aus start) fehlt");
  return deps.abrechnungsverfolgung;
}

function nummernFuerWebLogin(config) {
  return {
    freigabe: nummernFreigabe,
    abgleich: runNummernAbgleich,
    sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
  };
}

function elevenLabsMeldungen({ config, startGescheitert, gespraechGemeldet }) {
  const bodyParser = withParserErrors(express.raw({ type: () => true, limit: ELEVENLABS_MELDUNG_LIMIT }));
  return makeElevenLabsMeldungenRoute({ config, bodyParser, startGescheitert, gespraechGemeldet });
}

export async function buildApp(deps) {
  const {
    config,
    store,
    audit,
    callFinish,
    lifecycle,
    provisioning,
    ttsStore,
    directiveSynth,
    voiceRender,
    messaging,
    elevenLabsOutbound,
    inboundBridges,
    vorspannAblauf,
    anrufAenderungen,
    consultDelivery,
    durableAuditFor,
    telemetrie,
    auflegen,
    abschaltweiche,
    createPortalRunner,
    healthzOptionen,
    stripeKundeVerdrahtung,
  } = deps;

  const { terminateAndBillCall } = pruefePflichtabhaengigkeiten(deps);

  const app = express();
  app.set("trust proxy", 1);

  const { mcpDrosseln, mcpBodyParsers } = installGlobalMiddleware({
    app,
    config,
    telemetrie,
    abschaltweiche: abschaltweiche?.middleware,
  });
  registerPublicRoutes({ app, config, store, minutenverbrauch: deps.minutenverbrauch, healthzOptionen });
  registerPathRedirects({ app });
  registerInternRoutes({ app, config, store, texte: deps.texte, healthzOptionen });

  let operatorAuth = null;
  if (config.auth.sessionSecret) {
    await guardedBoot("Web-Login/Portal", async () => {
      operatorAuth = await wireWebLogin({
        app,
        config,
        store,
        audit,
        provision: provisioning.triggerTenantProvisioning,
        nummern: nummernFuerWebLogin(config),
        zeitplan: typeof provisioning.plane === "function" ? provisioning : undefined,
        createPortalRunner,
        stripeWebhookPath: STRIPE_WEBHOOK_PATH,
        appPath: APP_PATH,
        messaging,
        sendeAlarm: sendBootstrapAlertSms,
        sendeVorfall,
        reiheStripeKundeEin: provisioning.reiheStripeKundeEin,
      });
      stripeKundeVerdrahtung?.setzeHandler(operatorAuth.verarbeiteStripeKunde);
    });
  }

  registerStaticServing({ app, config });

  app.use(
    makeVoiceRoutes({
      store,
      config,
      audit,
      voiceRender,
      directiveSynth,
      ttsStore,
      lifecycle,
      finishCall: callFinish.finishCall,
      webhookEvents,
      providerFromHeaders,
      inboundSignatureVerifier,
      terminateAndBillCall,
      auflegen,
      billThunk,
      inboundBridges,
      vorspannAblauf,
    }),
  );

  app.use(
    makeElevenLabsWebhookRoutes({
      store,
      config,
      onConsultRaised: makeConsultRaised({ store, aenderungen: anrufAenderungen, isDraining: consultDelivery.isDraining }),
      onOpeningAwaited: makeOpeningWait({ store, aenderungen: anrufAenderungen, isDraining: consultDelivery.isDraining }),
      auditFor: durableAuditFor,
    }),
  );

  app.use(makeElevenLabsInitWebhookRoutes({ store, config, bridges: inboundBridges, outboundInitInhalt: elevenLabsOutbound?.initInhaltFor, vorspannText: vorspannAblauf?.gesagterText }));

  app.use(elevenLabsMeldungen(deps));

  registerApiRoutes({ app, deps: { ...deps, mcpDrosseln, mcpBodyParsers }, operatorAuth });

  app.use(errorHandler);

  return {
    app,
    accounts: operatorAuth?.accounts,
    auditStore: operatorAuth?.auditStore,
    zeitplaeneAnmelden: operatorAuth?.zeitplaeneAnmelden,
  };
}
