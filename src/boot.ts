import type { Express } from "express";
import { z } from "zod";
import {
  alarmEingangFindings,
  assertConfig,
  fristenEinstellungen,
  gatewayUrlForPort,
  setBoundGatewayPort,
  todayIsoDate,
  fakeOriginateBootBlocked,
  unpricedModels,
  unpricedPlanSlugs,
  providerRateOutOfBand,
  alertChannelFindings,
  alertChannelInputs,
  kostenAlarmFindings,
  ALARM_KANAL,
  bootstrapHealDecision,
  BOOTSTRAP_HEAL,
  latentCostPathFindings,
  sttProfileFindings,
  stalePriceFindings,
  platformAlertSenderFindings,
  elInboundAccessFindings,
  angekuendigterOriginFindings,
  type config as hermesKonfiguration,
} from "./config.ts";
import { configFingerprint, sleep, audit, fehlerText, imHintergrund, jetztDatum, jetztMs, type Zeitplaner } from "./utils/eingang.ts";
import type * as speicher from "./store/eingang.ts";
import { arbeitGehoertLebenderFremder } from "./store/eingang.ts";
import type { anrufdaten } from "./anrufdaten/eingang.ts";
import { sendBootstrapAlertSms, resolveBootstrapAlertSender } from "./anrufe/alert-sms.ts";
import { armedInboundSprechpfad, SPRECHPFAD } from "./anrufe/sprechpfad.ts";
import {
  pflichtTraegerFuerProfil,
  KOSTENPROFIL,
  BOOTSTRAP_TENANT_ID,
  ANRUF_AKTIV,
  normNum,
  PLATFORM_NUMBER_PURPOSE,
  DEFAULT_PROVIDER,
  BOOTSTRAP_NUMBER_HOLD_PURPOSE,
  START_ROUTINE,
  CATALOG_SLUGS,
  turnBudgetOverrun,
  hasOpenInCallConsult,
} from "./begriffe/eingang.ts";
import { priceIdForPlan } from "./billing/subscribe.ts";
import { probeMailBoot, starteLebenszeichen, type macheBetriebsdaten } from "./betrieb/eingang.ts";
import { elevenlabsNummern, runNummerntausch, loeschtaktBefund, type nummerndaten } from "./nummern/eingang.ts";
import { numberProvisioning, inboundSignatureVerifier } from "./telephony/registry.ts";
import { makeGracefulShutdown } from "./abschalten.ts";
import { pruefePreislisteBeimStart, starteAnrufkosten, starteAufbewahrung, starteKundenkennzahlen, starteNummernpruefung, starteNummerntausch, startePreisliste, starteTranskriptLauf, starteSweepTakt, starteFristenTakt } from "./zeitsteuerung.ts";
import { starteKiNachholen } from "./billing/ki-kosten.ts";
import { NACHBUCHEN_LOG } from "./billing/sprachminute-nachbuchen.ts";

export { starteSweepTakt } from "./zeitsteuerung.ts";

const BOOTSTRAP_HEAL_SMS_PREFIX = "[Hermes] Bootstrap: ";
const BELEGTE_ADRESSE = z.object({ port: z.number() });
const HEILUNG_WARTE_FRIST_MS = 30_000;
const HEILUNG_WARTE_TAKT_MS = 100;
const HEILUNG_UEBERSPRUNGEN_ZEILE = "[bootstrap-heal] uebersprungen: andere Instanz";

type Konfiguration = typeof hermesKonfiguration;
type Nummerndaten = typeof nummerndaten;
type Anrufdaten = typeof anrufdaten;
type Anruf = Awaited<ReturnType<Anrufdaten["aktiveAnrufeAlle"]>>[number];
type Befunde = ReturnType<typeof sttProfileFindings>;
type Absender = Awaited<ReturnType<typeof resolveBootstrapAlertSender>>;
type Fristen = Parameters<typeof starteFristenTakt>[0];
type Waechter = Parameters<typeof starteSweepTakt>[1];
type Abschaltteile = Parameters<typeof makeGracefulShutdown>[0];
type Nummerntausch = Parameters<typeof runNummerntausch>[0];

interface Hintergrundteile {
  config: Konfiguration;
  provisioning: { reconcileOrphanedProvisioning: () => Promise<unknown> };
  priceDriftWatch: { runBootProbe: () => Promise<unknown> };
  nachbuchlauf: Waechter["nachbuchlauf"];
  preislisteLauf: Parameters<typeof pruefePreislisteBeimStart>[0];
  minutenverbrauch: Parameters<typeof pruefePreislisteBeimStart>[1];
}

interface Warteschlange {
  startQueue: () => Promise<unknown>;
  stopQueue: () => Promise<unknown>;
}

interface Abrechnungsende {
  warteAufOffeneAbrechnungen: () => Promise<unknown>;
}

type Heilspeicher = Pick<Nummerndaten, "aktiveNummerVorhanden" | "nummernVorhanden" | "startBestand" | "bootstrapTenant"> &
  Pick<typeof speicher, "mitStartSperre">;
type Uebernahmespeicher = Pick<Anrufdaten, "uebernimmAnruf" | "aktiveAnrufeAlle" | "expireOpenConsults"> &
  Pick<typeof speicher, "besitzLage">;
type Startspeicher = Heilspeicher &
  Uebernahmespeicher &
  Pick<Nummerndaten, "aktiveNummerVon" | "plattformBindungenAbgleichen"> &
  Pick<Anrufdaten, "pruneOldData" | "transkripteAufraeumen"> &
  Pick<ReturnType<typeof macheBetriebsdaten>, "starteZustellungsLoeschtakt" | "kundenkennzahlenFesthalten"> &
  Pick<typeof speicher, "starteInstanzTakt"> &
  Pick<Waechter, "vorspannZustand"> &
  Abschaltteile["store"] &
  Fristen["store"] &
  Nummerntausch["store"];

interface Startteile extends Hintergrundteile {
  app: Pick<Express, "listen">;
  store: Startspeicher;
  lifecycle: Fristen["lifecycle"];
  provisioning: Hintergrundteile["provisioning"] & Waechter["provisioning"] & Warteschlange & Zeitplaner;
  durableAudit: (aktion: string, anfrage: null, detail: string) => void;
  outageWatch: Waechter["outageWatch"];
  priceDriftWatch: Hintergrundteile["priceDriftWatch"] & Waechter["priceDriftWatch"];
  anrufkostenLauf: Parameters<typeof starteAnrufkosten>[0];
  nachholliste: { nachholen: Fristen["nachholen"] };
  consultDelivery: { releaseOpenPolls: () => void };
  elevenLabsOutbound: { abfrageDurchLauf: Fristen["abfrage"]["pollen"] };
  vorspannAblauf: { beiFrist: Fristen["vorspann"]["bei"] };
  auflegen: { takt: Fristen["auflegen"] };
  leitungNachfrage: { takt: Fristen["nachfragen"] };
  inboundBridges: { uebergabeDurchLauf: Fristen["uebergabe"]["umleiten"] };
  inboundTrunkSweep: Parameters<typeof starteNummernpruefung>[0];
  auditStore?: Nummerntausch["audit"];
  abschaltweiche: NonNullable<Abschaltteile["abschaltweiche"]>;
  abschluesse: NonNullable<Abschaltteile["abschluesse"]>;
  zeitplaeneAnmelden?: (() => Promise<unknown>) | undefined;
  abrechnungsverfolgung?: Abrechnungsende;
}

const hasPrunedSomething = (removed: Awaited<ReturnType<Anrufdaten["pruneOldData"]>>): boolean => Object.values(removed).some((count) => count > 0);

async function runRetention(store: Pick<Anrufdaten, "pruneOldData">, config: Konfiguration): Promise<void> {
  const removed = await store.pruneOldData();
  if (!hasPrunedSomething(removed)) return;
  console.log(
    `[retention] geloescht: ${String(removed.calls)} Calls, ${String(removed.notifications)} Notifications, ` +
      `${String(removed.actionItems)} Action Items (aelter als ${String(config.privacy.retentionDays)} Tage), ` +
      `${String(removed.resultEvidence)} Ergebnis-Zitate (aelter als ${String(config.privacy.evidenceRetentionDays)} Tage)`,
  );
}

function assertPricedModels(config: Konfiguration): void {
  const unpriced = unpricedModels([config.llm.llmModel, config.llm.briefingModel], config.llm.modelPricesUsd);
  if (!unpriced.length) return;
  console.error(
    `[boot] Start abgebrochen: Modell(e) ohne Preis: ${unpriced.join(",")} - ` +
      "bitte in LLM_PRICES eintragen (Modell=Eingabe/Ausgabe in US-Dollar je Million Token, " +
      "mehrere mit Komma getrennt, z.B. modell-a=0.10/0.30,modell-b=0.05/0.20). Eine DATIERTE " +
      "Snapshot-ID ist ein ANDERER Schluessel als der Alias.",
  );
  process.exit(1);
}

function assertPricedPlans(config: Konfiguration): void {
  const unpriced = unpricedPlanSlugs(CATALOG_SLUGS, (slug) => priceIdForPlan(slug, config));
  if (!unpriced.length) return;
  console.error(
    `[boot] Start abgebrochen: Katalog-Tarif(e) ohne Stripe-Price-Id: ${unpriced.join(",")} - ` +
      "braucht JEDER Slug aus PLAN_CATALOG eine " +
      "STRIPE_<TARIF>_PRICE_ID. Ein buchbarer Tarif ohne Price ist eine Preisseite, die nichts verkauft.",
  );
  process.exit(1);
}

function warnStaleModelPrices(config: Konfiguration): void {
  for (const finding of stalePriceFindings(config.llm.modelPricesUsd, todayIsoDate()))
    console.warn(`[boot] Konfig-Warnung: ${finding.message}`);
}

function assertProviderRateInBand(config: Konfiguration): void {
  abortOnFatal(providerRateOutOfBand(config.billing.providerToBucketRateMicro));
}

function assertSttProfile(config: Konfiguration): void {
  abortOnFatal(sttProfileFindings(config.voice.sttProfile));
}

function abortOnFatal(findings: Befunde): void {
  const fatal = findings.find((finding) => finding.fatal);
  if (!fatal) return;
  console.error(`[boot] Start abgebrochen: ${fatal.message}`);
  process.exit(1);
}

function applyBootFindings(findings: Befunde): void {
  abortOnFatal(findings);
  for (const finding of findings) console.warn(`[boot] Konfig-Warnung: ${finding.message}`);
}

function warnAlertChannelUnset(config: Konfiguration): void {
  const alertChannelConfig = alertChannelInputs({
    billing: config.billing,
    mail: config.mail,
  });
  for (const finding of alertChannelFindings(alertChannelConfig))
    console.warn(`[boot] Konfig-Warnung: ${finding.message}`);
}

function warnAlarmEingangUnset(config: Konfiguration): void {
  for (const finding of alarmEingangFindings({
    betterstackAlertUrl: config.billing.betterstackAlertUrl,
    isProduction: config.server.isProduction,
    istStaging: config.voice.elevenLabsOutbound.environment === "staging",
  }))
    console.warn(`[boot] Konfig-Warnung: ${finding.message}`);
}

function warnKostenAlarmZielUnset(config: Konfiguration, durableAudit: Startteile["durableAudit"]): void {
  const [finding] = kostenAlarmFindings({ billing: config.billing, mail: config.mail });
  if (!finding) return;
  console.warn(`[boot] Konfig-Warnung: ${finding.message}`);
  durableAudit(finding.code, null, `kanaele=${ALARM_KANAL.KEINE}`);
}

function warnTurnBudgetOverrun(config: Konfiguration): void {
  const finding = turnBudgetOverrun({
    requestTimeoutMs: config.llm.llmRequestTimeoutMs,
    maxRetries: config.llm.llmMaxRetries,
    backoffMs: config.llm.llmBackoffMs,
    synthTimeoutMs: config.voice.elevenLabsPlayTts.synthTimeoutMs,
  });
  if (!finding) return;
  console.warn(
    `[boot] Konfig-Warnung: Turn-Budget ${String(finding.budgetMs)} ms ueberschreitet den ` +
      `Provider-Hardcut ${String(finding.hardcutMs)} ms um ${String(finding.overrunMs)} ms ` +
      "(LLM_REQUEST_TIMEOUT_MS/LLM_MAX_RETRIES/LLM_BACKOFF_MS/ELEVENLABS_SYNTH_TIMEOUT_MS).",
  );
}

function warnMissingProvisioningConnection(config: Konfiguration): void {
  if (!config.provisioning.provisioningEnabled || config.telephony.telnyxConnectionId) return;
  console.warn(
    "[boot] Konfig-Warnung: PROVISIONING_ENABLED=true ohne TELNYX_CONNECTION_ID - gekaufte Nummern " +
      "gehen ohne Voice-Routing raus und werden trotzdem aktiv geschaltet.",
  );
}

function warnTelnyxSignaturSchluessel(config: Konfiguration): void {
  if (inboundSignatureVerifier().schluesselGueltig(config.telephony.telnyxPublicKey)) return;
  console.warn(
    "[boot] Konfig-Warnung: TELNYX_PUBLIC_KEY ist leer oder kein Ed25519-Schluessel - jede " +
      "Telnyx-Rueckmeldung wird mit 403 abgewiesen (Anrufe bleiben stumm, Status dialing).",
  );
}

function warnApiSchluesselLeer(config: Konfiguration): void {
  const schluessel = {
    TELNYX_API_KEY: config.telephony.telnyxApiKey,
    ELEVENLABS_API_KEY: config.voice.elevenLabsOutbound.apiKey,
  };
  for (const [name, wert] of Object.entries(schluessel)) {
    if (wert) continue;
    console.warn(`[boot] Konfig-Warnung: ${name} ist leer - Anrufe koennen nicht gestartet werden.`);
  }
}

function warnTrunkZugangLeer(config: Konfiguration): void {
  const zugang = {
    TELNYX_SIP_TRUNK_USERNAME: config.voice.elevenLabsOutbound.trunkBenutzer,
    TELNYX_SIP_TRUNK_PASSWORD: config.voice.elevenLabsOutbound.trunkPasswort,
  };
  for (const [name, wert] of Object.entries(zugang)) {
    if (wert) continue;
    console.warn(`[boot] Konfig-Warnung: ${name} ist leer - Nummern bleiben bei ElevenLabs ohne Ausgang.`);
  }
}

function meldeElNummernregistrierung(config: Konfiguration): void {
  if (!elevenlabsNummern().sipRegistrarWennAktiv(config)) {
    console.warn(
      "[boot] Konfig-Warnung: ElevenLabs-Nummernregistrierung NICHT eingehaengt " +
        "(PROVISIONING_ENABLED muss true sein) - neue DIDs werden nicht " +
        "bei ElevenLabs registriert, ausgehende Anrufe von DIDs ohne Registrierung brechen ab.",
    );
    return;
  }
  console.log("[boot] ElevenLabs-Nummernregistrierung: eingehaengt (neue DIDs werden registriert)");
}

function assertLatentCostPaths(config: Konfiguration): void {
  const elInboundPflichtTraeger = pflichtTraegerFuerProfil(KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI);
  applyBootFindings(
    latentCostPathFindings({
      playTtsEnabled: config.voice.elevenLabsPlayTts.enabled,
      elInboundCarrierHasCollector: elInboundPflichtTraeger.length > 0,
    }),
  );
}

function assertElInboundAccess(config: Konfiguration): void {
  applyBootFindings(elInboundAccessFindings(config.voice.elevenLabsInbound));
}

function assertAngekuendigterOrigin(config: Konfiguration): void {
  applyBootFindings(
    angekuendigterOriginFindings({
      publicUrl: config.server.publicUrl,
      oauthAudience: config.auth.oauthAudience,
      allowedOrigins: config.safety.mcpAllowedOrigins,
      isProduction: config.server.isProduction,
    }),
  );
}

async function assertBootGates(
  config: Konfiguration,
  store: Pick<Nummerndaten, "aktiveNummerVorhanden">,
  durableAudit: Startteile["durableAudit"],
): Promise<void> {
  const ok = assertConfig();
  if (!ok) {
    console.error("[boot] Start abgebrochen: Safety-/Pflicht-Konfiguration ungueltig (siehe oben).");
    process.exit(1);
  }

  if (
    fakeOriginateBootBlocked({
      fakeOriginate: config.safety.fakeOriginate,
      skipTwilioSignatureCheck: config.safety.skipTwilioSignatureCheck,
    })
  ) {
    console.error(
      "[boot] Start abgebrochen: FAKE_ORIGINATE=true ist nur mit SKIP_TWILIO_SIGNATURE_CHECK=true " +
        "zulaessig (Test-Seam, in Produktion unzulaessig).",
    );
    process.exit(1);
  }

  if (!(await store.aktiveNummerVorhanden())) {
    console.error(
      "[boot] Keine aktive Nummer im Store. Erst seeden: " +
        "npm run bootstrap-tenant -- <e164> <provider>",
    );
    process.exit(1);
  }

  assertPricedModels(config);
  assertPricedPlans(config);
  warnStaleModelPrices(config);
  assertProviderRateInBand(config);
  assertSttProfile(config);
  assertAngekuendigterOrigin(config);
  warnAlertChannelUnset(config);
  warnAlarmEingangUnset(config);
  warnKostenAlarmZielUnset(config, durableAudit);
  warnTurnBudgetOverrun(config);
  warnMissingProvisioningConnection(config);
  warnTelnyxSignaturSchluessel(config);
  warnApiSchluesselLeer(config);
  warnTrunkZugangLeer(config);
  assertLatentCostPaths(config);
  assertElInboundAccess(config);
  meldeElNummernregistrierung(config);
}

function assertLoeschtakt(config: Konfiguration): void {
  const taktBefund = loeschtaktBefund(config);
  if (taktBefund) {
    console.error(`[boot] ${taktBefund} Kein Start.`);
    process.exit(1);
  }
}

export function inboundSprechpfadBannerLine(voice: Pick<Konfiguration["voice"], "elevenLabsPlayTts">): string {
  return probeLine(
    "Inbound-Sprechpfad",
    `${armedInboundSprechpfad(voice.elevenLabsPlayTts)} (ELEVENLABS_PLAY_TTS_ENABLED=${String(voice.elevenLabsPlayTts.enabled)})`,
    `${SPRECHPFAD.PLAY_TTS} faellt bei Synthese-Fehler oder ` +
      `Anbieter ohne Play-Audio fail-safe auf ${SPRECHPFAD.AZURE_SAY} zurueck`,
  );
}

export function inCallConsultBannerLine(tenancy: Pick<Konfiguration["tenancy"], "inCallConsultEnabled">): string {
  return tenancy.inCallConsultEnabled ? "In-Call-Consult: AKTIV (IN_CALL_CONSULT_ENABLED=true)" : "";
}

function envState(envKey: string, value: boolean, active: boolean): string {
  return `${active ? "AKTIV" : "aus"} (${envKey}=${String(value)})`;
}

function envFlagState(envKey: string, on: boolean): string {
  return envState(envKey, on, on);
}

function probeLine(label: string, state: string, remainingConditions: string): string {
  return `${label}: ${state} - ${remainingConditions}`;
}

function precallBriefingProbeLine(tenancy: Konfiguration["tenancy"]): string {
  return probeLine(
    "Vorab-Briefing",
    envFlagState("PRECALL_BRIEFING_ENABLED", tenancy.precallBriefingEnabled),
    `wirkt nur mit ASSISTANT_CONTEXT_ENABLED=${String(tenancy.assistantContextEnabled)}`,
  );
}

function researchProbeLine(research: Konfiguration["research"]): string {
  return probeLine(
    "Vorab-Recherche",
    envFlagState("RESEARCH_ENABLED", research.researchEnabled),
    "wirkt nur mit allowResearch am Tenant",
  );
}

function lookupProbeLine(research: Konfiguration["research"]): string {
  return `In-Call-Nachschlag: ${research.exaApiKey ? "AKTIV (EXA_API_KEY gesetzt)" : "aus (EXA_API_KEY fehlt)"}`;
}

function consultProbeLine(tenancy: Konfiguration["tenancy"]): string {
  return probeLine(
    "Consult-Kanal",
    envFlagState("CONSULT_ENABLED", tenancy.consultEnabled),
    `wirkt nur mit ASSISTANT_CONTEXT_ENABLED=${String(tenancy.assistantContextEnabled)} und allowConsult am Tenant`,
  );
}

export function capabilityProbeLines({ tenancy, research }: Pick<Konfiguration, "tenancy" | "research">): string[] {
  return [
    precallBriefingProbeLine(tenancy),
    researchProbeLine(research),
    lookupProbeLine(research),
    consultProbeLine(tenancy),
  ];
}

const NO_NEXT_SCHEDULE_LABEL = "keine";

export function modelPriceScheduleBannerLine(llm: Pick<Konfiguration["llm"], "modelPricesUsd" | "llmModel" | "briefingModel">): string {
  const label = (modelId: string): string => {
    const price = llm.modelPricesUsd[modelId];
    if (!price) throw new Error(`Modell ohne Preis: ${modelId}`);
    if (price.validFrom === null) return `${modelId} aus ${price.source}`;
    return `${modelId} ab ${price.validFrom} (naechste: ${price.nextValidFrom ?? NO_NEXT_SCHEDULE_LABEL})`;
  };
  return `Preisstaffeln: LLM_MODEL=${label(llm.llmModel)} | PRECALL_BRIEFING_MODEL=${label(llm.briefingModel)}`;
}

function publicUrlOrHint(server: Konfiguration["server"]): string {
  return server.publicUrl || "PUBLIC_URL fehlt!";
}

function logBootBanner(config: Konfiguration, port: number): void {
  console.log(`  [boot] deployed commit=${config.server.deployedCommit}`);
  console.log(`  [boot] configHash=${configFingerprint(config)}`);
  console.log(`\n  Hermes Gateway laeuft auf ${gatewayUrlForPort(port)}`);
  console.log(`  Dashboard:      ${gatewayUrlForPort(port)}`);
  console.log(
    `  Voice-Engine:   ${config.voice.voiceEngine}`,
  );
  console.log(`  ${inboundSprechpfadBannerLine(config.voice)}`);
  const inCallConsult = inCallConsultBannerLine(config.tenancy);
  if (inCallConsult) console.log(`  ${inCallConsult}`);
  for (const line of capabilityProbeLines(config)) console.log(`  ${line}`);
  console.log(
    `  MCP (HTTP):     ${publicUrlOrHint(config.server)}/mcp  <- als Custom Connector in Claude eintragen`,
  );
  console.log(`  Voice-Webhook:  ${publicUrlOrHint(config.server)}/voice/incoming`);
  console.log(`  Status-Callback:${publicUrlOrHint(config.server)}/voice/status`);
  console.log(
    `  Outbound:       ${config.safety.outboundFrozen ? "EINGEFROREN (OUTBOUND_FROZEN=true)" : "aktiv (Verifikation per Tenant: Abo+KYC)"}`,
  );
  console.log(
    `  Nummern-Gates:  Land ${config.safety.allowedCountryCodes.join(",")} | max ${String(config.safety.maxCallsPerHour)} Calls/h pro Tenant | Notruf-/Premium-Denylist aktiv`,
  );
  console.log(`  ${modelPriceScheduleBannerLine(config.llm)}`);
}

async function heileUnterSperre({ config, store }: { config: Konfiguration; store: Heilspeicher }): Promise<boolean> {
  if (await store.nummernVorhanden()) return false;
  await store.bootstrapTenant(
    normNum(config.provisioning.bootstrapE164),
    BOOTSTRAP_TENANT_ID,
    config.provisioning.bootstrapProvider,
  );
  console.log("[bootstrap-heal] Leerer Store aus den Deploy-Parametern geheilt (in-prozess, idempotent).");
  audit("bootstrap_store_geheilt", null, `provider=${config.provisioning.bootstrapProvider}`);
  sendBootstrapAlertSms({
    config,
    prefix: BOOTSTRAP_HEAL_SMS_PREFIX,
    detail: "leerer Store beim Boot aus den Deploy-Parametern geheilt",
    logTag: "bootstrap-heal",
    jetzt: jetztDatum,
  });
  return true;
}

async function warteAufHeilungDerAnderenInstanz(store: Heilspeicher, sperreBelegt: boolean): Promise<void> {
  const frist = jetztMs() + HEILUNG_WARTE_FRIST_MS;
  while (sperreBelegt && !(await store.nummernVorhanden()) && jetztMs() < frist) await sleep(HEILUNG_WARTE_TAKT_MS);
}

async function startLage(
  store: Heilspeicher,
): Promise<{ activeNumberPresent: true } | ({ activeNumberPresent: false } & Awaited<ReturnType<Heilspeicher["startBestand"]>>)> {
  if (await store.aktiveNummerVorhanden()) return { activeNumberPresent: true };
  return { activeNumberPresent: false, ...(await store.startBestand()) };
}

export async function healBootstrapStore({ config, store }: { config: Konfiguration; store: Heilspeicher }): Promise<string> {
  const decision = bootstrapHealDecision({
    ...(await startLage(store)),
    e164: config.provisioning.bootstrapE164,
    provider: config.provisioning.bootstrapProvider,
  });
  if (decision === BOOTSTRAP_HEAL.NOT_NEEDED) return decision;
  if (decision === BOOTSTRAP_HEAL.BLOCKED_STORE_NOT_FRESH) {
    console.warn(
      "[bootstrap-heal] Store ist nicht leer, aber ohne aktive Nummer - KEINE In-Prozess-Heilung " +
        "(Proliferations-Schutz). Manuell: npm run bootstrap-tenant.",
    );
    return decision;
  }
  if (decision === BOOTSTRAP_HEAL.BLOCKED_PARAMS) {
    if (config.provisioning.bootstrapE164)
      console.error(
        "[bootstrap-heal] BOOTSTRAP_E164/BOOTSTRAP_PROVIDER unbrauchbar " +
          "(E.164 + telnyx erwartet) - keine Heilung.",
      );
    return decision;
  }
  const lauf = await store.mitStartSperre(START_ROUTINE.HEILUNG, () =>
    heileUnterSperre({ config, store }),
  );
  if (lauf.uebersprungen || !lauf.ergebnis) {
    console.log(HEILUNG_UEBERSPRUNGEN_ZEILE);
    await warteAufHeilungDerAnderenInstanz(store, lauf.uebersprungen);
    return BOOTSTRAP_HEAL.NOT_NEEDED;
  }
  return decision;
}

function anbieterOderStandard(alertSender: Absender): string {
  if (!alertSender?.provider) return DEFAULT_PROVIDER;
  return alertSender.provider;
}

export function derivePlatformNumberBindings({ store, alertSender }: {
  store: Pick<Nummerndaten, "plattformBindungenAbgleichen">;
  alertSender: Absender;
}): ReturnType<Nummerndaten["plattformBindungenAbgleichen"]> {
  const e164 = alertSender?.e164 ?? "";
  const provider = anbieterOderStandard(alertSender);
  return store.plattformBindungenAbgleichen([
    {
      purpose: PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER,
      e164,
      provider,
      note: "abgeleitet aus der aktiven Bootstrap-Nummer (alert-sms.js)",
    },
    {
      purpose: BOOTSTRAP_NUMBER_HOLD_PURPOSE,
      e164,
      provider,
      note: "abgeleitet aus der aktiven Bootstrap-Nummer (Halt gegen Freigabe)",
    },
  ]);
}

async function uebernimmAnrufVonAusgefallenem(store: Uebernahmespeicher, call: Anruf): Promise<boolean> {
  try {
    return await store.uebernimmAnruf({ callId: call.id, tenantId: call.tenantId, alt: call.instanz });
  } catch (err) {
    console.error(`[boot] Uebernahme fehlgeschlagen call=${call.id}: ${fehlerText(err)}`);
    return false;
  }
}

async function expireOrphanedConsults(store: Uebernahmespeicher): Promise<void> {
  const lage = await store.besitzLage();
  const fremde = (await store.aktiveAnrufeAlle()).filter(
    (call) =>
      call.status === ANRUF_AKTIV &&
      call.instanz !== lage.eigene &&
      !arbeitGehoertLebenderFremder(call.instanz, lage),
  );
  const uebernommen: Anruf[] = [];
  for (const call of fremde) if (await uebernimmAnrufVonAusgefallenem(store, call)) uebernommen.push(call);
  const orphaned = uebernommen.filter(hasOpenInCallConsult);
  if (!orphaned.length) return;
  for (const call of orphaned) await store.expireOpenConsults(call.id);
  console.log(`[boot] verwaiste Rueckfragen geschlossen: ${String(orphaned.length)} Anrufe`);
}

const stoppeQueueMitAbrechnungen = (provisioning: Warteschlange, abrechnungsverfolgung: Abrechnungsende) => async (): Promise<unknown> => {
  const gestoppt = await provisioning.stopQueue();
  await abrechnungsverfolgung.warteAufOffeneAbrechnungen();
  return gestoppt;
};

async function starteWarteschlange(provisioning: Warteschlange): Promise<void> {
  try {
    await provisioning.startQueue();
  } catch (err) {
    console.error(`[boot] Warteschlange nicht erreichbar - fail-closed, kein Start: ${fehlerText(err)}`);
    process.exit(1);
  }
}

const meldeStartlaufFehler = (kennzeichen: string) => (fehler: unknown): void => {
  console.error(`${kennzeichen} Startlauf fehlgeschlagen:`, fehlerText(fehler));
};

const fehlerMarke = (fehler: unknown): unknown => Reflect.get(Object(fehler), "code") ?? Reflect.get(Object(fehler), "name") ?? "unbekannt";

function starteHintergrundlaeufe({ config, provisioning, priceDriftWatch, nachbuchlauf, preislisteLauf, minutenverbrauch }: Hintergrundteile): void {
  imHintergrund(() => provisioning.reconcileOrphanedProvisioning(), meldeStartlaufFehler("[provision-reconcile]"));
  imHintergrund(() => probeMailBoot(config), (fehler) => {
    console.error("[mail] Sonde unerwartet gescheitert", fehlerMarke(fehler));
  });
  imHintergrund(() => priceDriftWatch.runBootProbe(), (err) => {
    console.error("[price-drift] Boot-Sonde:", fehlerText(err));
  });
  imHintergrund(() => nachbuchlauf.nachbuchen(), (err) => {
    console.error(NACHBUCHEN_LOG, fehlerText(err));
  });
  pruefePreislisteBeimStart(preislisteLauf, minutenverbrauch);
  starteLebenszeichen(config.server);
}

export async function bootServer({
  app,
  config,
  store,
  lifecycle,
  provisioning,
  durableAudit,
  outageWatch,
  priceDriftWatch,
  nachbuchlauf, anrufkostenLauf, preislisteLauf, minutenverbrauch, nachholliste,
  consultDelivery,
  elevenLabsOutbound,
  vorspannAblauf,
  auflegen,
  leitungNachfrage,
  inboundBridges,
  inboundTrunkSweep,
  auditStore,
  abschaltweiche, abschluesse,
  zeitplaeneAnmelden,
  abrechnungsverfolgung,
}: Startteile): Promise<void> {
  if (!abrechnungsverfolgung) throw new Error("bootServer: abrechnungsverfolgung (aus start) fehlt");
  await healBootstrapStore({ config, store });
  const alertSender = await resolveBootstrapAlertSender(store);
  const openPlatformBindings = await derivePlatformNumberBindings({ store, alertSender });
  for (const finding of platformAlertSenderFindings({ openBindings: openPlatformBindings }))
    console.warn(`[boot] ${finding.message}`);
  await assertBootGates(config, store, durableAudit);

  assertLoeschtakt(config);

  await starteWarteschlange(provisioning);

  try {
    await zeitplaeneAnmelden?.();
  } catch (err) {
    console.error(`[boot] Web-Login-Zeitpläne nicht anmeldbar - fail-closed, kein Start: ${fehlerText(err)}`);
    process.exit(1);
  }

  await store.starteZustellungsLoeschtakt(provisioning);
  await starteAufbewahrung(() => runRetention(store, config), provisioning);
  await starteTranskriptLauf(store.transkripteAufraeumen, provisioning);
  await starteAnrufkosten(anrufkostenLauf, provisioning);
  await startePreisliste(preislisteLauf, provisioning);
  await starteKundenkennzahlen(store.kundenkennzahlenFesthalten, provisioning);
  await starteNummernpruefung(inboundTrunkSweep, provisioning);
  await starteNummerntausch(() => runNummerntausch({ store, config, numberProvisioning, audit: auditStore }), provisioning);
  await starteKiNachholen();

  await starteSweepTakt(
    config,
    {
      provisioning,
      outageWatch,
          priceDriftWatch, vorspannZustand: store.vorspannZustand,
      nachbuchlauf,
    },
    provisioning,
  );

  starteFristenTakt({ store, lifecycle, fristen: fristenEinstellungen, abfrage: { pollen: elevenLabsOutbound.abfrageDurchLauf }, uebergabe: { umleiten: inboundBridges.uebergabeDurchLauf }, vorspann: { bei: vorspannAblauf.beiFrist }, auflegen: auflegen.takt, nachfragen: leitungNachfrage.takt, nachholen: nachholliste.nachholen });

  const uebernimmVerwaisteArbeit = async () => {
    await provisioning.reconcileOrphanedProvisioning();
    await expireOrphanedConsults(store);
  };
  const instanzTakt = await store.starteInstanzTakt({ nachMeldung: uebernimmVerwaisteArbeit });

  await expireOrphanedConsults(store);

  const httpServer = app.listen(config.server.port, () => {
    httpServer.off("error", beendeBeiFehlerBeimBelegen);
    const { port } = BELEGTE_ADRESSE.parse(httpServer.address());
    setBoundGatewayPort(port);
    logBootBanner(config, port);
    starteHintergrundlaeufe({ config, provisioning, priceDriftWatch, nachbuchlauf, preislisteLauf, minutenverbrauch });
  });
  const beendeBeiFehlerBeimBelegen = (err: Error): void => {
    console.error(`[boot] Port ${String(config.server.port)} nicht belegbar - fail-closed, kein Start: ${fehlerText(err)}`);
    process.exit(1);
  };
  httpServer.once("error", beendeBeiFehlerBeimBelegen);

  const gracefulShutdown = makeGracefulShutdown({
    httpServer,
    store,
    config,
    releaseLongPolls: consultDelivery.releaseOpenPolls,
    stopQueue: stoppeQueueMitAbrechnungen(provisioning, abrechnungsverfolgung),
    abschaltweiche,
    abschluesse,
    instanzTakt,
  });
  const schalteAb = (signal: string): void => {
    imHintergrund(() => gracefulShutdown(signal), (fehler) => {
      console.error("[shutdown] Abschalten fehlgeschlagen:", fehlerText(fehler));
    });
  };
  process.once("SIGTERM", schalteAb);
  process.once("SIGINT", schalteAb);
}
