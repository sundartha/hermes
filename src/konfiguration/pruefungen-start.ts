import { existsSync } from "fs";
import path from "path";
import { alarmEingangFindings } from "./alarm-eingang-pruefung.ts";
import {
  isInsecureHttpIssuer,
  isSelfServiceLive,
  type PruefungenKonfiguration,
} from "./pruefungen-produktion.ts";

export type StartKonfiguration = PruefungenKonfiguration & {
  llm: {
    anthropicApiKey: string | undefined;
    llmProvider: string;
    llmProviderFallback: string | undefined;
    deepseekApiKey: string | undefined;
  };
  server: { webDistDir: string; publicDir: string };
  auth: {
    sessionSecret: string | undefined;
    statusToken: string | undefined;
    probeToken: string | undefined;
    deployToken: string | undefined;
  };
  store: { databaseUrl: string | undefined };
  billing: {
    paymentEnabled: boolean;
    stripeSecretKey: string | undefined;
    stripeWebhookSecret: string | undefined;
    numberSetupFeeCents: number;
    betterstackAlertUrl: string | undefined;
  };
  voice: {
    elevenLabsInbound: { begruessungslautEnabled: boolean };
    elevenLabsOutbound: { environment: string };
  };
  provisioning: { provisioningEnabled: boolean };
  mail: object;
};

interface Befund {
  fatal: boolean;
  message: string;
}

interface Voraussetzung {
  fehlt: () => boolean;
  name: string;
}

type AlarmKanalEingabe = object;
type StandardKonfiguration = () => StartKonfiguration;
type ErkenneProduktion = () => boolean;
type Fehlerliste = () => string[];
type ProductionHinweise = (cfg?: StartKonfiguration, isProduction?: boolean) => string[];
type AlertChannelInputs = (teile: {
  billing: StartKonfiguration["billing"];
  mail: StartKonfiguration["mail"];
}) => AlarmKanalEingabe;
type AlertChannelFindings = (eingabe: AlarmKanalEingabe) => Befund[];

export interface StartAbhaengigkeiten {
  standardConfig: StandardKonfiguration;
  erkenneProduktion: ErkenneProduktion;
  fehlerliste: Fehlerliste;
  productionFootguns: ProductionHinweise;
  productionAuthHints: ProductionHinweise;
  alertChannelInputs: AlertChannelInputs;
  alertChannelFindings: AlertChannelFindings;
  stripeSchluesselModusFindings: (eingabe: {
    stripeSecretKey: string | undefined;
    isProduction: boolean;
    istStaging: boolean;
  }) => Befund[];
  llmProvider: { DEEPSEEK: string };
  begruessungslautPfad: string;
  umgebung: { PROFILES_JSON?: string | undefined };
}

const isPositiveIntegerFee = (cents: number): boolean => Number.isInteger(cents) && cents > 0;

const webLoginInfraReady = (config: StartKonfiguration): boolean => Boolean(config.auth.sessionSecret);

const REQUIRED_CONFIG = (
  config: StartKonfiguration,
  { llmProvider, begruessungslautPfad }: StartAbhaengigkeiten,
): Voraussetzung[] => [
  { fehlt: () => !config.llm.anthropicApiKey, name: "ANTHROPIC_API_KEY" },
  {
    fehlt: () =>
      (config.llm.llmProvider === llmProvider.DEEPSEEK ||
        config.llm.llmProviderFallback === llmProvider.DEEPSEEK) &&
      !config.llm.deepseekApiKey,
    name: "DEEPSEEK_API_KEY (weil LLM_PROVIDER/LLM_PROVIDER_FALLBACK=deepseek)",
  },
  {
    fehlt: () => !config.server.publicUrl || config.server.publicUrl.includes("CHANGE-ME"),
    name: "PUBLIC_URL",
  },
  {
    fehlt: () => config.auth.mcpAuth === "oauth" && !config.auth.oauthIssuerUrl,
    name: "OAUTH_ISSUER_URL (weil MCP_AUTH=oauth)",
  },
  {
    fehlt: () => !config.store.databaseUrl,
    name: "DATABASE_URL",
  },
  {
    fehlt: () => config.billing.paymentEnabled && !config.billing.stripeSecretKey,
    name: "STRIPE_SECRET_KEY (weil PAYMENT_ENABLED=true)",
  },
  {
    fehlt: () => config.billing.paymentEnabled && !config.billing.stripeWebhookSecret,
    name: "STRIPE_WEBHOOK_SECRET (weil PAYMENT_ENABLED=true)",
  },
  {
    fehlt: () =>
      config.billing.paymentEnabled && !isPositiveIntegerFee(config.billing.numberSetupFeeCents),
    name: "NUMBER_SETUP_FEE_CENTS (weil PAYMENT_ENABLED=true, muss ganzzahlig > 0 sein)",
  },
  {
    fehlt: () =>
      Boolean(config.server.webDistDir) &&
      !existsSync(path.join(config.server.webDistDir, "index.html")),
    name: "WEB_DIST_DIR-Build (kein index.html im angegebenen Verzeichnis - 'astro build' in apps/web?)",
  },
  {
    fehlt: () =>
      config.voice.elevenLabsInbound.begruessungslautEnabled &&
      !existsSync(path.join(config.server.publicDir, begruessungslautPfad)),
    name: `Begruessungslaut-Asset (public${begruessungslautPfad} fehlt - node scripts/render-begruessungslaut.mjs)`,
  },
];

function sharedTokenFindings({
  statusToken,
  probeToken,
  deployToken,
}: {
  statusToken: string | undefined;
  probeToken: string | undefined;
  deployToken: string | undefined;
}): string[] {
  const befunde: string[] = [];
  if (statusToken && statusToken === deployToken)
    befunde.push(
      "HERMES_STATUS_TOKEN und HERMES_DEPLOY_TOKEN sind gleich - der Statusschluessel braucht einen eigenen Wert.",
    );
  if (probeToken && (probeToken === deployToken || probeToken === statusToken))
    befunde.push(
      "HERMES_PROBE_TOKEN ist gleich HERMES_DEPLOY_TOKEN oder HERMES_STATUS_TOKEN - der Probe-Schluessel braucht einen eigenen Wert.",
    );
  return befunde;
}

const fatalMessages = (findings: Befund[]): string[] =>
  findings.filter((befund) => befund.fatal).map((befund) => befund.message);

function fatalConfigFindings(
  config: StartKonfiguration,
  isProduction: boolean,
  abhaengigkeiten: StartAbhaengigkeiten,
): string[] {
  const {
    fehlerliste,
    productionFootguns,
    alertChannelInputs,
    alertChannelFindings,
    stripeSchluesselModusFindings,
  } = abhaengigkeiten;
  const alertChannelConfig = alertChannelInputs({
    billing: config.billing,
    mail: config.mail,
  });
  const { betterstackAlertUrl } = config.billing;
  const istStaging = config.voice.elevenLabsOutbound.environment === "staging";
  return [
    ...fehlerliste(),
    ...productionFootguns(config, isProduction),
    ...sharedTokenFindings(config.auth),
    ...fatalMessages(alarmEingangFindings({ betterstackAlertUrl, isProduction, istStaging })),
    ...fatalMessages(alertChannelFindings(alertChannelConfig)),
    ...fatalMessages(
      stripeSchluesselModusFindings({
        stripeSecretKey: config.billing.stripeSecretKey,
        isProduction,
        istStaging,
      }),
    ),
  ];
}

function reportFatalConfig(missing: string[], fatal: string[]): void {
  console.error("\n[Konfiguration fatal] Boot wird verweigert:");
  for (const name of missing) console.error(`  - fehlt/ungueltig: ${name}`);
  for (const befund of fatal) console.error(`  - ${befund}`);
  console.error("(.env pruefen; .env.example kopieren: cp .env.example .env)\n");
}

function warnLocalOnlyFootguns(config: StartKonfiguration): void {
  if (config.safety.skipTwilioSignatureCheck)
    console.error(
      "[Sicherheit] SKIP_TWILIO_SIGNATURE_CHECK=true - /voice-Webhooks ungeprueft (nur lokal ok)!",
    );
  if (config.auth.mcpAuth === "off")
    console.error("[Sicherheit] MCP_AUTH=off - /mcp ohne jede Pruefung offen (nur lokale Demos)!");
}

function warnConfigurationHints(
  config: StartKonfiguration,
  { umgebung }: StartAbhaengigkeiten,
): void {
  if (umgebung.PROFILES_JSON)
    console.error(
      "[Hinweis] PROFILES_JSON wird nicht mehr gelesen; Rechteprofile liegen nur noch im Speicher.",
    );
  if (config.billing.paymentEnabled && !config.provisioning.provisioningEnabled)
    console.error(
      "[Konfiguration] PAYMENT_ENABLED ohne PROVISIONING_ENABLED ist wirkungslos (kein echter Kauf -> kein Capture).",
    );
  if (isSelfServiceLive(config) && !webLoginInfraReady(config))
    console.error(
      "[Hinweis] SELF_SERVICE_ENABLED braucht den Web-Login (SESSION_SECRET) - sonst sind die /api/self-service/*-Routen nicht erreichbar.",
    );
}

export function pruefungenStartMit(abhaengigkeiten: StartAbhaengigkeiten): {
  assertConfig: () => boolean;
} {
  const { standardConfig, erkenneProduktion, productionAuthHints } = abhaengigkeiten;
  return {
    assertConfig() {
      const config = standardConfig();
      const isProduction = erkenneProduktion();
      const missing = REQUIRED_CONFIG(config, abhaengigkeiten)
        .filter((eintrag) => eintrag.fehlt())
        .map((eintrag) => eintrag.name);
      const fatal = fatalConfigFindings(config, isProduction, abhaengigkeiten);
      if (missing.length || fatal.length) reportFatalConfig(missing, fatal);
      if (!isProduction) warnLocalOnlyFootguns(config);
      warnConfigurationHints(config, abhaengigkeiten);
      if (!isProduction && isInsecureHttpIssuer(config.auth.oauthIssuerUrl))
        console.error(
          "[Sicherheit] OAUTH_ISSUER_URL ist nicht https - nur fuer lokale Tests zulaessig (SSRF/MITM-Risiko)!",
        );
      for (const hint of productionAuthHints(config, isProduction)) console.error(hint);
      return missing.length === 0 && fatal.length === 0;
    },
  };
}
