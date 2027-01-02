import path from "path";
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import {
  securityHeaders,
  keepErrorsOutOfCaches,
  createRateLimiter,
  errorHandler,
  makeFixedWindowCounter,
  RATE_WINDOW_MS,
  RATE_SWEEP_INTERVAL_MS,
  uebernehmeBesucherAdresse,
  anfrageKennungMiddleware,
  anfrageMessung,
  KEINE_TELEMETRIE,
  HTTP_BAD_REQUEST,
  HTTP_FOUND,
  HTTP_NOT_FOUND,
  HTTP_SERVER_ERROR,
  jetztMs,
  type Zeitplaner,
} from "./utils/eingang.ts";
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
import { makeInboxRoutes } from "./posteingang/routen/api-inbox.ts";
import { makeBillingRoutes } from "./billing/routen/api-billing.ts";
import { makeCallRoutes } from "./anrufe/routen/api-calls.ts";
import {
  APP_ALIAS_PATHS,
  APP_PATH,
  internalIdentity,
  isTrustedLocalCaller,
  LEGACY_PORTAL_PATH,
  LOGIN_ALIAS_PATHS,
  makeFeedbackRoutes,
  makeOnboardRoutes,
  OWNER_ID,
  registerWellKnown,
  tenantOwnsCall,
} from "./kundenkonto/eingang.ts";
import { makeDeployInfoRoutes } from "./betrieb/routen/api-deploy-info.ts";
import { makeHealthzRoutes } from "./betrieb/routen/healthz.ts";
import { sendBootstrapAlertSms, sendeVorfall } from "./anrufe/eingang.ts";
import type { Abrechnungsverfolgung } from "./anrufe/call-termination.ts";
import { makeInternAnrufeLaufendRoutes } from "./betrieb/routen/intern-anrufe-laufend.ts";
import { makeInternAnrufpauseRoutes } from "./betrieb/routen/intern-anrufpause.ts";
import { makeInternStatusRoutes } from "./betrieb/routen/intern-status.ts";
import { makeMcpRoutes } from "./mcp/routen/mcp.ts";
import { bearerAbgewiesen } from "./betrieb/routen/bearer-schluessel.ts";
import { makeInternProbeMcpRoutes } from "./mcp/routen/intern-probe-mcp.ts";
import { wireWebLogin, type WebLogin, type WebLoginTeile } from "./wiring/web-login.ts";
import { guardedBoot, type config as hermesKonfiguration } from "./config.ts";
import { makeAntwortdauerMiddleware } from "./anrufe/antwortdauer.ts";
import { OFFENE_WEICHE } from "./abschaltweiche.ts";
import { makeMinutenverbrauchRoutes } from "./billing/eingang.ts";
import { elevenlabsNummern, nummernFreigabe, runNummernAbgleich } from "./nummern/eingang.ts";

type Erstes<F extends (...args: never[]) => unknown> = Parameters<F>[0];
type Konfiguration = typeof hermesKonfiguration;
type Anrufrouten = Erstes<typeof makeCallRoutes>;
type Leserouten = Erstes<typeof makeReadRoutes>;
type Posteingangsrouten = Erstes<typeof makeInboxRoutes>;
type Anmelderouten = Erstes<typeof makeOnboardRoutes>;
type Mcprouten = Erstes<typeof makeMcpRoutes>;
type Proberouten = Erstes<typeof makeInternProbeMcpRoutes>;
type Sprachrouten = Erstes<typeof makeVoiceRoutes>;
type Werkzeugrouten = Erstes<typeof makeElevenLabsWebhookRoutes>;
type Initrouten = Erstes<typeof makeElevenLabsInitWebhookRoutes>;
type Meldungsroute = Erstes<typeof makeElevenLabsMeldungenRoute>;
type Statusrouten = Erstes<typeof makeInternStatusRoutes>;
type Rueckfragen = Erstes<typeof makeConsultRaised>;
type Anrufstart = NonNullable<Anrufrouten["anrufstart"]>;
type HealthzOptionen = Omit<Erstes<typeof makeHealthzRoutes>, "config" | "poolZustand">;

interface AppTeil {
  app: Express;
}

interface McpVorstufe {
  mcpDrosseln: Mcprouten["mcpDrosseln"];
  mcpBodyParsers: RequestHandler[];
}

interface GlobaleMiddleware extends AppTeil {
  config: Pick<Konfiguration, "safety" | "voice"> & { telemetry?: Pick<Konfiguration["telemetry"], "telemetryInstanceId"> };
  telemetrie?: Erstes<typeof anfrageMessung> | undefined;
  abschaltweiche?: RequestHandler | undefined;
}

interface InterneRouten extends AppTeil {
  config: Konfiguration;
  store: Erstes<typeof makeInternAnrufeLaufendRoutes>["store"] &
    Erstes<typeof makeInternAnrufpauseRoutes>["store"] &
    Statusrouten["store"] &
    Proberouten["store"];
  texte: Proberouten["texte"];
  healthzOptionen?: HealthzOptionen | undefined;
}

interface OeffentlicheRouten extends AppTeil {
  config: Erstes<typeof makeHealthzRoutes>["config"] & {
    server: Pick<Konfiguration["server"], "openaiAppsChallengeToken" | "webDistDir">;
  };
  store: Pick<Erstes<typeof makeHealthzRoutes>, "poolZustand">;
  minutenverbrauch: Erstes<typeof makeMinutenverbrauchRoutes>;
  healthzOptionen?: HealthzOptionen | undefined;
}

interface ApiTeile {
  config: Konfiguration;
  store: Anrufrouten["store"] & { leitungsplaetze: Anrufrouten["leitungsplaetze"] } & Leserouten["store"] &
    Posteingangsrouten["store"] &
    Erstes<typeof makeBillingRoutes>["store"] &
    Anmelderouten["store"] &
    Mcprouten["store"];
  audit: Anrufrouten["audit"] & Leserouten["audit"] & Posteingangsrouten["audit"] & Anmelderouten["audit"];
  callFinish: Pick<Anrufrouten, "finishCall">;
  lifecycle: Anrufrouten["arm"];
  provisioning: Anmelderouten["provisioning"] & { reiheAnrufstartEin: NonNullable<Anrufstart["einreihen"]> };
  outboundGates: Anrufrouten["outboundGates"];
  callQuotaDenial: NonNullable<Anrufrouten["callQuotaDenial"]>;
  requestTenant: Mcprouten["requestTenant"];
  requireTenant: Erstes<typeof makeFeedbackRoutes>["tenant"]["requireTenant"];
  mandantAufloesen: RequestHandler;
  mandantZuAnmeldung: Anmelderouten["mandantZuAnmeldung"];
  consultDelivery: Anrufrouten["consultDelivery"];
  elevenLabsOutbound?:
    | {
        anrufBeauftragung: Anrufrouten["anrufBeauftragung"];
        endActiveCall: Anrufrouten["endActiveCall"];
        macheAnrufstartAuftrag: Anrufstart["macheAuftrag"];
        initInhaltFor: Initrouten["outboundInitInhalt"];
      }
    | undefined;
  anrufstartVerdrahtung?: Anrufstart["verdrahtung"];
  abschaltweiche?: { middleware: RequestHandler; laeuft: () => boolean } | undefined;
  vorspannErzeuger: NonNullable<Anrufrouten["erzeugeVorspann"]>;
  vorspannAblauf: Anrufrouten["vorspannAblauf"];
  auflegen: Anrufrouten["auflegen"];
  texte: Mcprouten["texte"] & Pick<Leserouten, "ergebnisseIn"> & Pick<Posteingangsrouten, "ergebnisseIn">;
  abrechnungsverfolgung: Abrechnungsverfolgung;
}

interface AppErgebnis extends AppTeil {
  accounts: WebLogin["accounts"] | undefined;
  auditStore: WebLogin["auditStore"] | undefined;
  zeitplaeneAnmelden: WebLogin["zeitplaeneAnmelden"] | undefined;
}

interface WebLoginAbhaengigkeiten extends Pick<WebLoginTeile, "config" | "store" | "audit" | "createPortalRunner" | "messaging"> {
  provisioning: (Zeitplaner | { plane?: undefined }) & {
    triggerTenantProvisioning: WebLoginTeile["provision"];
    reiheStripeKundeEin: WebLoginTeile["reiheStripeKundeEin"];
  };
  stripeKundeVerdrahtung?: { setzeHandler: (handler: WebLogin["verarbeiteStripeKunde"]) => unknown } | undefined;
}

type Abhaengigkeiten = ApiTeile &
  WebLoginAbhaengigkeiten &
  Omit<Meldungsroute, "bodyParser"> &
  Pick<InterneRouten, "store" | "healthzOptionen"> &
  Pick<OeffentlicheRouten, "store" | "minutenverbrauch"> &
  Pick<GlobaleMiddleware, "telemetrie"> &
  Pick<Sprachrouten, "store" | "audit" | "lifecycle" | "ttsStore" | "directiveSynth" | "voiceRender" | "inboundBridges" | "vorspannAblauf"> & {
    store: Werkzeugrouten["store"] & Initrouten["store"] & Rueckfragen["store"];
    inboundBridges: Initrouten["bridges"];
    vorspannAblauf: { gesagterText: Initrouten["vorspannText"] };
    anrufAenderungen: Rueckfragen["aenderungen"];
    consultDelivery: { isDraining: () => boolean };
    durableAuditFor: Werkzeugrouten["auditFor"];
  };

const BODY_LIMIT = "100kb";
const ELEVENLABS_MELDUNG_LIMIT = "5mb";
const LOGIN_PATH = "/auth/login";
const STRIPE_WEBHOOK_PATH = "/webhooks/stripe";
const VOICE_PATH_PREFIX = "/voice";
const WEBHOOKS_PATH_PREFIX = "/webhooks/";
const WELL_KNOWN_PATH_PREFIX = "/.well-known/";
const OHNE_GRENZE_JE_ADRESSE = [VOICE_PATH_PREFIX, WEBHOOKS_PATH_PREFIX, WELL_KNOWN_PATH_PREFIX];
const isMcpPost = (req: Request) => req.method === "POST" && req.path === "/mcp";
const hatEigenenParser = (req: Request) => isMcpPost(req) || (req.method === "POST" && req.path === ELEVENLABS_MELDUNGEN_PATH);
const INSTANZ_KOPF = "x-hermes-instanz";
const OPENAI_CHALLENGE_PATH = "/.well-known/openai-apps-challenge";
export const SECURITY_TXT_PATH = "/.well-known/security.txt";
export const SECURITY_CONTACT = `mailto:${KONTAKT_ADRESSE}`;
export const SECURITY_TXT_EXPIRES = "2027-09-01T00:00:00.000Z";
export const SECURITY_TXT_BODY =
  `Contact: ${SECURITY_CONTACT}\n` + `Expires: ${SECURITY_TXT_EXPIRES}\n` + `Preferred-Languages: de, en\n`;
const captureRawBody = (req: Request, _res: unknown, buf: Buffer) => {
  if (req.path.startsWith(VOICE_PATH_PREFIX) || req.path === STRIPE_WEBHOOK_PATH)
    Object.assign(req, { rawBody: buf });
};

const nenneInstanz = (instanz: string | undefined): RequestHandler => (_req, res, next) => {
  res.set(INSTANZ_KOPF, instanz);
  next();
};

const FEHLERART = z.string().min(1);
const ABGELEHNTER_KOERPER = z.object({
  status: z.number().gte(HTTP_BAD_REQUEST).lt(HTTP_SERVER_ERROR),
  type: FEHLERART.nullish().catch(null),
});
const abgelehnterKoerper = (err: unknown) => ABGELEHNTER_KOERPER.safeParse(err).data;

function respondToParserError(err: unknown, res: Response, next: NextFunction): void {
  if (!err) {
    next();
    return;
  }
  const ablehnung = abgelehnterKoerper(err);
  if (!ablehnung) {
    next(err);
    return;
  }
  res.status(ablehnung.status).json({ error: ablehnung.type?.replaceAll(".", "_") ?? "bad_request" });
}

function logRejectedVoiceBody(err: unknown, req: Request): void {
  const ablehnung = abgelehnterKoerper(err);
  if (!ablehnung || !req.path.startsWith(VOICE_PATH_PREFIX)) return;
  console.log(`[voice] body_abgelehnt status=${String(ablehnung.status)} typ=${ablehnung.type ?? "unbekannt"}`);
}

const withParserErrors = (parser: RequestHandler): RequestHandler => (req, res, next) => {
  parser(req, res, (err?: unknown) => {
    logRejectedVoiceBody(err, req);
    respondToParserError(err, res, next);
  });
};

const ausserMitEigenemParser = (parser: RequestHandler): RequestHandler => (req, res, next) => {
  if (hatEigenenParser(req)) {
    next();
    return;
  }
  parser(req, res, next);
};

function makeInitTokenSchranke(config: GlobaleMiddleware["config"]) {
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
}: GlobaleMiddleware): McpVorstufe {
  app.use(uebernehmeBesucherAdresse);
  app.use(anfrageKennungMiddleware);
  app.use(securityHeaders);
  app.use(keepErrorsOutOfCaches);
  app.use("/mcp", nenneInstanz(config.telemetry?.telemetryInstanceId));
  app.use(abschaltweiche);
  app.use(anfrageMessung(telemetrie));
  app.use(VOICE_PATH_PREFIX, makeAntwortdauerMiddleware(jetztMs));

  const rateLimiter = createRateLimiter(config.safety.rateLimitPerMin);
  const initSchranke = makeInitTokenSchranke(config);
  app.use((req, res, next) => {
    if (istInitWebhookAnfrage(req)) {
      initSchranke(req, res, next);
      return;
    }
    const ohneGrenze = OHNE_GRENZE_JE_ADRESSE.some((anfang) => req.path.startsWith(anfang));
    if (isMcpPost(req) || ohneGrenze || isTrustedLocalCaller(req)) {
      next();
      return;
    }
    rateLimiter(req, res, next);
  });

  const urlencodedParser = withParserErrors(
    express.urlencoded({ extended: false, inflate: false, limit: BODY_LIMIT, verify: captureRawBody }),
  );
  const jsonParser = withParserErrors(
    express.json({ inflate: false, limit: BODY_LIMIT, verify: captureRawBody }),
  );
  app.use(ausserMitEigenemParser(urlencodedParser));
  app.use(ausserMitEigenemParser(jsonParser));

  const mcpDrosseln = makeMcpDrosseln({ limitPerMin: config.safety.rateLimitPerMin });

  return { mcpDrosseln, mcpBodyParsers: [urlencodedParser, jsonParser] };
}

function registerInternRoutes({ app, config, store, texte, healthzOptionen = {} }: InterneRouten): void {
  app.use(makeInternAnrufeLaufendRoutes({ config, store }));
  app.use(makeInternAnrufpauseRoutes({ config, store }));
  app.use(makeInternStatusRoutes({ config, store, fruehwarnung: healthzOptionen.fruehwarnung }));
  app.use(makeInternProbeMcpRoutes({ config, store, bearerAbgewiesen, texte }));
}

export function registerPublicRoutes({ app, config, store, minutenverbrauch, healthzOptionen = {} }: OeffentlicheRouten): void {
  app.use(makeHealthzRoutes({ config, poolZustand: store.poolZustand, ...healthzOptionen }));

  app.get(SECURITY_TXT_PATH, (_req, res) => res.type("text/plain").send(SECURITY_TXT_BODY));

  app.get("/api/plans", (_req, res) => res.json(OEFFENTLICHER_TARIFKATALOG));

  app.use(makeMinutenverbrauchRoutes(minutenverbrauch));

  app.get(OPENAI_CHALLENGE_PATH, (_req, res) => {
    const token = config.server.openaiAppsChallengeToken;
    if (!token) {
      res.status(HTTP_NOT_FOUND).end();
      return;
    }
    res.type("text/plain").send(token);
  });

  registerWellKnown(app);

  if (!config.server.webDistDir) {
    app.get("/", (_req, res) => {
      res.redirect(HTTP_FOUND, LOGIN_PATH);
    });
  }
}

export function registerPathRedirects({ app }: AppTeil): void {
  const umleitungAuf = (ziel: string): RequestHandler => (_req, res) => {
    res.redirect(HTTP_FOUND, ziel);
  };
  for (const pfad of LOGIN_ALIAS_PATHS) app.get(pfad, umleitungAuf(LOGIN_PATH));
  for (const pfad of APP_ALIAS_PATHS) app.get(pfad, umleitungAuf(APP_PATH));
}

const ASTRO_ASSET_DIR = "_astro";
const HTML_SUFFIX = ".html";
const FONT_SUFFIX = ".woff2";
const ONE_YEAR_SECONDS = 31_536_000;
const IMMUTABLE_CACHE_CONTROL = `public, max-age=${String(ONE_YEAR_SECONDS)}, immutable`;
const UNTIL_NEXT_DEPLOY_CACHE_CONTROL = `public, max-age=0, s-maxage=${String(ONE_YEAR_SECONDS)}`;
const HTML_CACHE_CONTROL = "no-cache";

function cacheControlForStaticFile(filePath: string, astroDirPrefix: string): string {
  if (filePath.endsWith(HTML_SUFFIX)) return HTML_CACHE_CONTROL;
  if (filePath.startsWith(astroDirPrefix)) return IMMUTABLE_CACHE_CONTROL;
  return UNTIL_NEXT_DEPLOY_CACHE_CONTROL;
}

export function registerStaticServing({ app, config }: AppTeil & { config: { server: Pick<Konfiguration["server"], "webDistDir" | "publicDir"> } }): void {
  const astroDirPrefix = path.join(config.server.webDistDir, ASTRO_ASSET_DIR) + path.sep;
  const setHeaders = (res: Response, filePath: string) => {
    res.set("Cache-Control", cacheControlForStaticFile(filePath, astroDirPrefix));
    if (filePath.endsWith(FONT_SUFFIX)) res.set("Access-Control-Allow-Origin", "*");
  };
  if (config.server.webDistDir) {
    app.get(LEGACY_PORTAL_PATH, (req, res) => {
      const queryAt = req.originalUrl.indexOf("?");
      const search = queryAt === -1 ? "" : req.originalUrl.slice(queryAt);
      res.redirect(HTTP_FOUND, APP_PATH + search);
    });
    app.use(express.static(config.server.webDistDir, { setHeaders }));
    app.get("/app/*", (_req, res) => {
      res.sendFile(path.join(config.server.webDistDir, "app", "index.html"));
    });
  }
  app.use(express.static(config.server.publicDir, { setHeaders }));
}

export function registerApiRoutes({ app, deps, operatorAuth }: AppTeil & { deps: ApiTeile & McpVorstufe; operatorAuth: WebLogin | null }): void {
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
    mandantZuAnmeldung,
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
        einreihen: provisioning.reiheAnrufstartEin,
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

  app.use(makeOnboardRoutes({ store, mandantZuAnmeldung, config, audit, provisioning, operatorAuth }));

  app.use(makeDeployInfoRoutes({ config, operatorAuth }));

  app.use(
    makeMcpRoutes({ config, store, requestTenant, mandantAufloesen, mcpDrosseln, bodyParsers: mcpBodyParsers, texte }),
  );
}

function pruefePflichtabhaengigkeiten(deps: Partial<Pick<Abhaengigkeiten, "texte" | "abrechnungsverfolgung">>): Abrechnungsverfolgung {
  if (!deps.texte) throw new Error("buildApp: deps.texte (Texterzeugung aus start) fehlt");
  if (!deps.abrechnungsverfolgung) throw new Error("buildApp: deps.abrechnungsverfolgung (aus start) fehlt");
  return deps.abrechnungsverfolgung;
}

function nummernFuerWebLogin(config: Konfiguration): NonNullable<WebLoginTeile["nummern"]> {
  return {
    freigabe: nummernFreigabe,
    abgleich: runNummernAbgleich,
    sipRegistrar: elevenlabsNummern().sipRegistrarWennAktiv(config),
  };
}

async function baueWebLogin(app: Express, deps: WebLoginAbhaengigkeiten): Promise<WebLogin | null> {
  const { config, store, audit, provisioning, createPortalRunner, messaging, stripeKundeVerdrahtung } = deps;
  const webLogin: { auth: WebLogin | null } = { auth: null };
  if (config.auth.sessionSecret) {
    await guardedBoot("Web-Login/Portal", async () => {
      const auth = await wireWebLogin({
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
      webLogin.auth = auth;
      stripeKundeVerdrahtung?.setzeHandler(auth.verarbeiteStripeKunde);
    });
  }
  return webLogin.auth;
}

function elevenLabsMeldungen({ config, startGescheitert, gespraechGemeldet }: Omit<Meldungsroute, "bodyParser">) {
  const bodyParser = withParserErrors(express.raw({ type: () => true, inflate: false, limit: ELEVENLABS_MELDUNG_LIMIT }));
  return makeElevenLabsMeldungenRoute({ config, bodyParser, startGescheitert, gespraechGemeldet });
}

export async function buildApp(deps: Abhaengigkeiten): Promise<AppErgebnis> {
  const {
    config,
    store,
    audit,
    callFinish,
    lifecycle,
    ttsStore,
    directiveSynth,
    voiceRender,
    elevenLabsOutbound,
    inboundBridges,
    vorspannAblauf,
    anrufAenderungen,
    consultDelivery,
    durableAuditFor,
    telemetrie,
    auflegen,
    abschaltweiche,
    healthzOptionen,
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

  const operatorAuth = await baueWebLogin(app, deps);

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

  app.use(makeElevenLabsInitWebhookRoutes({ store, config, bridges: inboundBridges, outboundInitInhalt: elevenLabsOutbound?.initInhaltFor, vorspannText: (callId, tenantId) => vorspannAblauf.gesagterText(callId, tenantId) }));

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
