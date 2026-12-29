import dotenv from "dotenv";
import os from "os";
import path from "path";
import {
  CENTS_PER_EUR,
  MODEL_PRICE_RATE_FIELDS,
  DEFAULT_STT_PROFILE,
  EL_BEGRUESSUNGSLAUT_PFAD,
  LLM_PROVIDER,
} from "./begriffe/eingang.ts";
import {
  EXCHANGE_RATE_DEFAULTS,
  FX_MICRO_PER_UNIT,
  MODEL_PRICE_SCHEDULES,
  preiseMit,
  todayIsoDate,
} from "./konfiguration/preise.ts";
import { gatewayUrlForPort, gatewayUrlMit } from "./konfiguration/gateway-url.ts";
import {
  attachNamespaces,
  buildNamespaceSurface,
  guardedConfig,
} from "./konfiguration/oberflaeche.ts";
import {
  isSelfServiceLive,
  pruefungenProduktionMit,
} from "./konfiguration/pruefungen-produktion.ts";
import { pruefungenStartMit } from "./konfiguration/pruefungen-start.ts";
import { umgebungMit } from "./konfiguration/umgebung.ts";
import { rohwerteAuth } from "./konfiguration/rohwerte-auth.ts";
import { rohwerteBilling } from "./konfiguration/rohwerte-billing.ts";
import { minutenJeTarif } from "./konfiguration/minuten-je-tarif.ts";
import { rohwerteLlm } from "./konfiguration/rohwerte-llm.ts";
import { rohwerteMail } from "./konfiguration/rohwerte-mail.ts";
import { rohwerteMetrics } from "./konfiguration/rohwerte-metrics.ts";
import { rohwertePrivacy } from "./konfiguration/rohwerte-privacy.ts";
import { rohwerteResearch } from "./konfiguration/rohwerte-research.ts";
import { QUELLORDNER, rohwerteServer } from "./konfiguration/rohwerte-server.ts";
import { rohwerteProvisioning } from "./konfiguration/rohwerte-provisioning.ts";
import { rohwerteFristen, rohwerteSafety } from "./konfiguration/rohwerte-safety.ts";
import { rohwerteStore } from "./konfiguration/rohwerte-store.ts";
import { rohwerteTelephony } from "./konfiguration/rohwerte-telephony.ts";
import { rohwerteTenancy } from "./konfiguration/rohwerte-tenancy.ts";
import { rohwerteVoice } from "./konfiguration/rohwerte-voice.ts";
import { rohwerteWerkzeug } from "./konfiguration/rohwerte-werkzeug.ts";
import {
  alertChannelFindings,
  alertChannelInputs,
  fuerAudienceVergleich,
  kanonischeAudience,
  stripeSchluesselModusFindings,
} from "./konfiguration/boot-guard.ts";
import { MS_PER_DAY, MS_PER_MINUTE, merkeLogGeheimnisse } from "./utils/eingang.ts";

const __dirname = QUELLORDNER;
const env: {
  NODE_ENV?: string | undefined;
  METRIKEN_OTLP_URL?: string | undefined;
  METRIKEN_OTLP_BENUTZER?: string | undefined;
  METRIKEN_OTLP_TOKEN?: string | undefined;
  RENDER_INSTANCE_ID?: string | undefined;
  METRIKEN_INTERVALL_MS?: string | undefined;
  ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED?: string | undefined;
  ELEVENLABS_INBOUND_SIP_USER?: string | undefined;
  ELEVENLABS_INBOUND_SIP_PASSWORD?: string | undefined;
  ELEVENLABS_INIT_WEBHOOK_TOKEN?: string | undefined;
  PROVIDER_TO_BUCKET_RATE_MICRO?: string | undefined;
  LLM_PRICES?: string | undefined;
} = process.env;
if (env.NODE_ENV !== "test") {
  dotenv.config({ path: path.join(__dirname, "..", ".env") });
}
merkeLogGeheimnisse(process.env);

const ERGEBNIS_WARTEZEIT_STANDARD_MIN = 10;

const fatalConfigErrors: string[] = [];

const umgebung = umgebungMit(fatalConfigErrors, process.env);
export const {
  numEnv,
  boolEnv,
  enumEnv,
  isoInstantEnv,
  routeCentsEnv,
  csvEnv,
  stripTrailingSlash,
} = umgebung;
const { detectProduction, modellPreiseEnv, textEnv } = umgebung;

export const fristenEinstellungen = Object.freeze(rohwerteFristen(process.env, umgebung));
export const ergebnisWartezeitMs = numEnv("ERGEBNIS_WARTEZEIT_MS", process.env["ERGEBNIS_WARTEZEIT_MS"], {
  fallback: ERGEBNIS_WARTEZEIT_STANDARD_MIN * MS_PER_MINUTE,
  min: 1,
  max: MS_PER_DAY,
});
export { alarmEingangFindings } from "./konfiguration/alarm-eingang-pruefung.ts";
export type { MinutenJeTarif } from "./konfiguration/minuten-je-tarif.ts";
export {
  ALARM_KANAL,
  alertChannelFindings,
  alertChannelInputs,
  angekuendigterOriginFindings,
  BOOTSTRAP_HEAL,
  bootstrapHealDecision,
  elInboundAccessFindings,
  fakeOriginateBootBlocked,
  guardedBoot,
  instanzZahlFindings,
  kostenAlarmFindings,
  latentCostPathFindings,
  mailerKonstruierbar,
  platformAlertSenderFindings,
  providerRateOutOfBand,
  stalePriceFindings,
  sttProfileFindings,
  unpricedModels,
  unpricedPlanSlugs,
} from "./konfiguration/boot-guard.ts";
export { DEPLOYED_COMMIT_UNKNOWN } from "./konfiguration/rohwerte-server.ts";
export { TELNYX_API_BASE_STANDARD } from "./konfiguration/rohwerte-telephony.ts";
export { ELEVENLABS_API_BASE_STANDARD } from "./konfiguration/rohwerte-voice.ts";

export function configFatalErrors(): string[] {
  return fatalConfigErrors.slice();
}

export function eurToCents(eur: number): number {
  return Math.round(eur * CENTS_PER_EUR);
}

export const VOICE_ENGINE = Object.freeze({ BUDGET: "budget" });


export const { resolveModelPrices } = preiseMit(MODEL_PRICE_RATE_FIELDS);
export { MINUTENFAKTOR_SAETZE } from "./konfiguration/preise.ts";
export { todayIsoDate, QUELLORDNER };

const rawConfig = {
  ...rohwerteLlm(process.env, umgebung),

  ...rohwerteResearch(process.env, umgebung),

  ...rohwerteMetrics(process.env, umgebung),

  telemetryOtlpUrl: textEnv(env.METRIKEN_OTLP_URL, "").trim(),
  telemetryOtlpUser: textEnv(env.METRIKEN_OTLP_BENUTZER, "").trim(),
  telemetryOtlpToken: textEnv(env.METRIKEN_OTLP_TOKEN, "").trim(),
  telemetryInstanceId: textEnv(env.RENDER_INSTANCE_ID, os.hostname()).trim(),
  telemetryIntervalMs: numEnv("METRIKEN_INTERVALL_MS", env.METRIKEN_INTERVALL_MS, {
    fallback: MS_PER_MINUTE,
    min: 10,
  }),

  ...rohwerteTelephony(process.env, umgebung),

  ...rohwerteVoice(process.env, umgebung, DEFAULT_STT_PROFILE),

  elevenLabsInbound: {
    begruessungslautEnabled: boolEnv(
      "ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED",
      env.ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED,
      { fallback: true },
    ),
    sipUser: textEnv(env.ELEVENLABS_INBOUND_SIP_USER, "").trim(),
    sipPassword: textEnv(env.ELEVENLABS_INBOUND_SIP_PASSWORD, "").trim(),
    initWebhookToken: textEnv(env.ELEVENLABS_INIT_WEBHOOK_TOKEN, "").trim(),
  },

  ...rohwerteWerkzeug(process.env),

  ...rohwerteBilling(process.env, umgebung),

  minutenJeTarif: minutenJeTarif(process.env, umgebung),

  ...rohwerteProvisioning(process.env, umgebung),

  ...rohwerteStore(process.env, umgebung),

  ...rohwerteServer(process.env, umgebung, __dirname),

  ...rohwerteSafety(process.env, umgebung),
  ...rohwerteTenancy(process.env, umgebung),
  ...rohwertePrivacy(process.env, umgebung),

  ...rohwerteAuth(process.env, umgebung),

  ...rohwerteMail(process.env, umgebung),

  voiceEngine: VOICE_ENGINE.BUDGET,


  modelPricesUsd: {
    ...resolveModelPrices(MODEL_PRICE_SCHEDULES, todayIsoDate()),
    ...modellPreiseEnv("LLM_PRICES", env.LLM_PRICES),
  },
  usdToEur:
    numEnv("PROVIDER_TO_BUCKET_RATE_MICRO", env.PROVIDER_TO_BUCKET_RATE_MICRO, {
      fallback: Math.round(EXCHANGE_RATE_DEFAULTS.usdToEur * FX_MICRO_PER_UNIT),
      min: 1,
    }) / FX_MICRO_PER_UNIT,
};

export const CONFIG_NAMESPACES = Object.freeze({
  safety: ["outboundFrozen", "allowedCountryCodes", "maxCallsPerHour", "perTargetCallCap", "perTargetWindowMs", "rateLimitPerMin", "serverInstanzen", "csrfEnforce", "mcpAllowedOrigins", "mcpOriginEnforce", "skipTwilioSignatureCheck", "fakeOriginate"],
  billing: ["minutenJeTarif", "stripeSecretKey", "stripePublishableKey", "stripeApiBase", "paymentCurrency", "providerCurrency", "providerToBucketRateMicro", "costTruingSweepIntervalMs", "platformAlertSmsTo", "betterstackAlertUrl", "outageAlertWindowMs", "outageAlertMinFailures", "outageAlertMinAttempts", "outageAlertFailSharePercent", "outageAlertDebounceMs", "outageAlertRetryMs", "outageAlertSelfTestIntervalMs", "inboundOutageAlertWindowMs", "inboundOutageAlertMinFailures", "inboundOutageAlertMinAttempts", "inboundOutageAlertFailSharePercent", "platformHoldEscalationMaxAgeMs", "platformFixedCostUsdCentsPerMonth", "numberMonthlyCostCents", "stripeStarterPriceId", "stripePlusPriceId", "stripeBusinessPriceId", "stripeNumberSetupPriceId", "stripeMinutesSmallPriceId", "stripeMinutesMediumPriceId", "stripeMinutesLargePriceId", "stripeWebhookSecret", "stripeCustomerRetryDelayMs", "priceDriftMinIntervalMs", "priceDriftUnknownEscalateAfter"],
  provisioning: ["maxNumbersPerTenant", "provisioningEnabled", "provisioningRedriveMaxAgeMs", "provisioningCountry", "geoEnabled", "geoDbPath", "bootstrapE164", "bootstrapProvider", "nummernOhneKontoLoeschen"],
  auth: ["mcpAuthToken", "mcpAuth", "oauthIssuerUrl", "oauthAudience", "sessionSecret", "oidcClientId", "oidcClientSecret", "workosApiBase", "workosManagementApiKey", "adminEmails", "loginRateLimitPerMin", "sessionTtlSeconds", "loginCookieTtlSeconds", "dashboardPassword", "ownerIdpSubject", "devLoginEnabled", "webhookZustellungSecret", "deployToken", "statusToken", "probeToken"],
  mail: ["brevoApiBase", "brevoApiKey", "smtpHost", "smtpPort", "smtpUser", "smtpPassword", "mailFrom", "platformAlertMailTo"],
  llm: ["anthropicApiKey", "llmProvider", "llmBaseUrl", "llmApiKey", "llmExtraBody", "llmModel", "llmRequestTimeoutMs", "llmMaxRetries", "llmBackoffMs", "llmBreakerThreshold", "llmBreakerWindowMs", "llmBreakerCooldownMs", "modelPricesUsd", "usdToEur", "briefingModel", "briefingTimeoutMs", "summaryTimeoutMs", "texteFristMs", "ergebnisFristMs", "texteSperrfensterMs"],
  voice: ["voiceEngine", "elevenLabsPlayTts", "elevenLabsToolToken", "elevenLabsWebhookSecret", "elevenLabsTenantTokenRequired", "elevenLabsOutbound", "elevenLabsInbound", "sttProfile", "sttSpeechTimeoutSec", "callerSubstanceMinLen", "toolFollowUpEnabled"],
  telephony: ["telnyxApiKey", "telnyxPublicKey", "telnyxApiBase", "telnyxConnectionId", "telnyxCallControlAppId", "telnyxSipTrunkConnectionId", "telnyxAccountSid"],
  tenancy: ["multiTenant", "mcpUiEnabled", "assistantContextEnabled", "selfServiceEnabled", "precallBriefingEnabled", "consultEnabled", "inCallConsultEnabled", "consultWaitMs", "consultOpenMs", "elConsultDeliveryMs", "elConsultAckMs", "elConsultAnswerMs"],
  server: ["port", "publicUrl", "publicUrlExplicit", "isProduction", "deployedCommit", "openaiAppsChallengeToken", "dataDir", "publicDir", "webDistDir", "shutdownDrainTimeoutMs", "herzschlagUrl", "herzschlagTaktMs", "herzschlagVerzugGrenzeMs", "herzschlagFristMs"],
  store: ["databaseUrl", "kennzahlenDatabaseUrl", "queueBackend", "webhookZustellungLoeschtaktMs", "webhookZustellungZugriffFristMs", "elevenLabsPlaetze", "elevenLabsPlaetzeReserve", "telnyxPlaetze", "telnyxPlaetzeReserve"],
  metrics: ["metricsEnabled", "logRequestId"],
  telemetry: ["telemetryOtlpUrl", "telemetryOtlpUser", "telemetryOtlpToken", "telemetryInstanceId", "telemetryIntervalMs"],
  privacy: ["retentionDays", "evidenceRetentionDays"],
  research: ["researchEnabled", "researchMaxUses", "researchSearchFeeCents", "lookupSearchFeeCents", "exaApiKey", "exaApiBase"],
  werkzeug: ["renderApiKey"],
} as const);

export { attachNamespaces, isSelfServiceLive };

export const config = guardedConfig(buildNamespaceSurface(rawConfig, CONFIG_NAMESPACES));

const { setBoundGatewayPort, resolveGatewayUrl } = gatewayUrlMit({
  umgebung: process.env,
  stripTrailingSlash,
  standardPort: () => rawConfig.port,
});
export { gatewayUrlForPort, setBoundGatewayPort, resolveGatewayUrl };

const pruefSicht = () => ({
  auth: rawConfig,
  safety: rawConfig,
  store: rawConfig,
  server: rawConfig,
  tenancy: rawConfig,
  llm: rawConfig,
  research: rawConfig,
  billing: rawConfig,
  voice: rawConfig,
  provisioning: rawConfig,
  mail: rawConfig,
});

export const { productionFootguns, productionAuthHints } = pruefungenProduktionMit({
  umgebung: process.env,
  standardConfig: pruefSicht,
  erkenneProduktion: detectProduction,
  fuerAudienceVergleich,
  kanonischeAudience,
});

export const { assertConfig, fehlendeLlmEinstellungen } = pruefungenStartMit({
  standardConfig: pruefSicht,
  fehlerliste: configFatalErrors,
  erkenneProduktion: detectProduction,
  productionFootguns,
  productionAuthHints,
  alertChannelInputs,
  alertChannelFindings,
  stripeSchluesselModusFindings,
  llmProvider: LLM_PROVIDER,
  begruessungslautPfad: EL_BEGRUESSUNGSLAUT_PFAD,
  umgebung: process.env,
});
