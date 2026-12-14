import { KOSTENPROFIL } from "../billing/kostenarten.ts";
import type { Nachbuchung } from "../billing/metering.ts";
import { keepsTranscriptForCustomer, keepsTranscriptForDiagnosis } from "../diagnostic-retention.ts";
import { grundUndTerminSatz, type FremdeTexte } from "./ergebnis-saetze.ts";
import { kundentext, type Textpaket } from "../i18n/kundentext.ts";
import { ergebnisZustand } from "./ergebnis-zustand.ts";
import { reportSystematicOutage } from "./outage-report.ts";
import { ergebnisSchreiben } from "./anruf-abschluss.ts";
import { AT_CAPACITY, FAILURE_REASON_BASE_TOKENS, RESULT_UNKNOWN, anbieterAbbruchAus, failureReasonBase } from "./failure-reason.ts";
import { BRIDGE_STATE, bridgeStateOf, istOutboundElProfil, uebergabeGescheitert } from "../elevenlabs/inbound-bridge-state.ts";
import { elevenlabsOutbound } from "../elevenlabs/registry.ts";
import { messeAnrufEnde } from "../utils/betriebsmessung.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { maskiereLogText } from "../log-maske.ts";
import { ANRUF_AKTIV, anrufZustandVon } from "../begriffe/anruf-zustand.ts";
import type { AlarmConfig } from "./outage-report.ts";

export { warteAufOffeneAbrechnungen } from "./call-termination.ts";

interface Anruf {
  id: string;
  direction: string;
  to: string;
  from: string;
  status: string;
  failureReason?: string | null;
  costProfile: unknown;
  twilioSid: unknown;
  callControlId: unknown;
  elevenlabsConversationId: unknown;
  elFallbackAt: unknown;
  answeredUnclearReason: unknown;
  answeredAt?: string | null;
  startedAt: string;
  endedAt: string;
  tenantId: string;
  summary?: string | null;
  objectiveAchieved?: boolean | null;
  billedAt: unknown;
  diagnostic?: unknown;
  language?: string | undefined;
  result?: NonNullable<Parameters<typeof ergebnisZustand>[0]["result"]> | null;
  transcript: { role?: string; text?: string }[];
}

interface Zusammenfassung {
  summary: string;
  actionItems: string[];
}

interface Einstellungen {
  allowSummaries?: unknown;
}

type Ergebnisspeicher = Parameters<typeof ergebnisSchreiben> extends [unknown, unknown, infer Ablage] ? Ablage : never;

interface Speicher extends Ergebnisspeicher {
  callActionItems: (callId: string) => Promise<{ text: string }[]>;
  purgeTranscript: (callId: string) => Promise<unknown>;
  addNotification: (title: string, body: string, callId: string) => Promise<unknown>;
  tenantContext: (tenantId: string) => { settings: Einstellungen };
  withStoreLock: (arbeit: () => Promise<unknown>) => Promise<unknown>;
  releaseOutboundReserve: (call: Anruf) => Promise<unknown>;
  markBilled: (callId: string) => Promise<unknown>;
  markInboxEntry: (callId: string, wuerdig: boolean) => Promise<unknown>;
  getCall?: (callId: string) => Anruf | null | undefined;
  leseCallUngebunden?: (callId: string) => Promise<Anruf | null | undefined>;
  save: () => unknown;
}

interface Konfiguration extends AlarmConfig {
  billing: AlarmConfig["billing"] & { paymentEnabled: boolean };
  privacy: { retentionDays?: number; diagnosticRetentionDays: number };
}

interface Metering {
  recordVoiceMinuteMeter: (call: Anruf, occurredAt?: string) => unknown;
  reconcileVoiceBudget: (call: Anruf) => Promise<unknown>;
}

interface Metriken {
  logCallCapacity: (angabe: { detail: string }) => unknown;
}

interface Leitungsplaetze {
  freigeben: (callId: string) => unknown;
}

interface BudgetReservierung {
  freigeben: (auftrag: { callId: string; tenantId: string }) => unknown;
}

interface Abschluss {
  finishCall: (call: Anruf | null | undefined) => Promise<void>;
  releaseReserve: (call: Anruf, optionen?: { wirfBeiFehler?: boolean }) => Promise<unknown>;
  settleBilling: (call: Anruf, nachbuchung?: Nachbuchung) => Promise<void>;
}

type Audit = Parameters<typeof reportSystematicOutage>[0]["audit"];
type Texte = Textpaket["postCall"];

const ABGESCHLOSSENE_ANRUFE_HOECHSTENS = 10_000;

function merkeAbgeschlossen(abgeschlossen: Set<string>, callId: string): void {
  if (abgeschlossen.size >= ABGESCHLOSSENE_ANRUFE_HOECHSTENS) {
    for (const aeltester of abgeschlossen) {
      abgeschlossen.delete(aeltester);
      break;
    }
  }
  abgeschlossen.add(callId);
}

const ANBIETER_ENDE_GRUENDE = new Set<string | null>(["failed", "busy", "no-answer"]);

const TELNYX_LEITUNG_PROFILE = new Set<unknown>([
  KOSTENPROFIL.TELNYX_BUDGET,
  KOSTENPROFIL.TELNYX_INBOUND_BUDGET,
  KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
]);

const anbieterMeldetEnde = (call: Anruf): boolean =>
  TELNYX_LEITUNG_PROFILE.has(call.costProfile) &&
  (call.status === "completed" || ANBIETER_ENDE_GRUENDE.has(failureReasonBase(call.failureReason)));

const nieEineLeitung = (call: Anruf): boolean =>
  call.status !== "cancelled" &&
  !call.twilioSid &&
  !call.callControlId &&
  !call.elevenlabsConversationId &&
  failureReasonBase(call.failureReason) !== RESULT_UNKNOWN;

const endeGespeichert = (call: Anruf): boolean => call.status !== ANRUF_AKTIV && Boolean(call.endedAt);

const endeSteht = (call: Anruf): boolean => anbieterMeldetEnde(call) || nieEineLeitung(call);

function capacityDetail(reason: string | null | undefined): string | null {
  if (failureReasonBase(reason) !== AT_CAPACITY) return null;
  return String(reason).slice(AT_CAPACITY.length + 1);
}

function messgrund(call: Anruf): string {
  const basis = String(failureReasonBase(call.failureReason));
  if (call.status === "completed") {
    if (call.answeredUnclearReason === elevenlabsOutbound().ANSWERED_REASON_NOT_ANSWERED) return NO_ANSWER;
    return FAILURE_REASON_BASE_TOKENS.includes(basis) ? basis : GRUND_KEINER;
  }
  return FAILURE_REASON_BASE_TOKENS.includes(basis) ? basis : GRUND_SONSTIG;
}

function messeEnde(call: Anruf): void {
  const grund = messgrund(call);
  messeAnrufEnde({
    richtung: call.direction,
    ergebnis: grund === GRUND_KEINER ? "completed" : "failed",
    grund,
    dauerS: abstandS(call.answeredAt, call.endedAt),
    annahmeS: abstandS(call.startedAt, call.answeredAt),
  });
}

function lehneUnbekanntenZustandAb(call: Anruf): boolean {
  if (anrufZustandVon(call.status) !== null) return false;
  console.error(`[call-finish] Anruf ${call.id}: unbekannter Zustand, kein Ende gemeldet`);
  return true;
}

function abstandS(vonIso: string | null | undefined, bisIso: string | null | undefined): number | null {
  const abstandMs = Date.parse(String(bisIso)) - Date.parse(String(vonIso));
  return Number.isFinite(abstandMs) && abstandMs >= 0 ? abstandMs / MS_PER_SECOND : null;
}

const EL_UEBERGABE_LOG_PREFIX = "[el-uebergabe]";
const GRUND_KEINER = "keiner";
const NO_ANSWER = "no-answer";
const GRUND_SONSTIG = "sonstig";
const GESCHEITERT_ZUSTAND_FUER_LOG: Readonly<Record<string, string | undefined>> = Object.freeze({
  [BRIDGE_STATE.WARTET]: "wartet",
  [BRIDGE_STATE.RUECKFALL]: "rueckfall",
  [BRIDGE_STATE.KEIN_EL_INBOUND]: "abgewiesen",
});
function logGescheiterteUebergabe(call: Anruf): void {
  const zustand = GESCHEITERT_ZUSTAND_FUER_LOG[bridgeStateOf(call)];
  console.log(`${EL_UEBERGABE_LOG_PREFIX} gescheitert call=${call.id} grund=${call.failureReason ?? GRUND_KEINER} zustand=${String(zustand)}`);
}

async function storedActionItemTexts(store: Speicher, callId: string): Promise<string[]> {
  return (await store.callActionItems(callId)).map((item) => item.text);
}

interface Abschlusskontext {
  store: Speicher;
  config: Konfiguration;
  call: Anruf;
  mailer: unknown;
  audit: Audit;
  messaging: unknown;
  metrics: Metriken;
}

async function reportFailedCall({ store, config, call, mailer, audit, messaging, metrics }: Abschlusskontext): Promise<void> {
  const detail = capacityDetail(call.failureReason);
  if (detail) metrics.logCallCapacity({ detail });
  await reportSystematicOutage({ store, config, call, audit, messaging, mailer });
}

function keepsForCustomer({ store, config, call, summaryCreated }: {
  store: Speicher;
  config: Konfiguration;
  call: Anruf;
  summaryCreated: boolean;
}): boolean {
  return keepsTranscriptForCustomer({
    call,
    settings: store.tenantContext(call.tenantId).settings,
    privacy: config.privacy,
    summaryCreated,
  });
}

async function gespeicherteSummary(store: Speicher, callId: string): Promise<string | null | undefined> {
  if (store.leseCallUngebunden) return (await store.leseCallUngebunden(callId))?.summary;
  return store.getCall?.(callId)?.summary;
}

async function neuGelesen(store: Speicher, call: Anruf): Promise<Anruf> {
  try {
    const gelesen = store.leseCallUngebunden ? await store.leseCallUngebunden(call.id) : store.getCall?.(call.id);
    return gelesen ?? call;
  } catch (err) {
    console.error(`[summary] Anruf neu lesen fehlgeschlagen call=${call.id}: ${fehlerText(err)}`);
    return call;
  }
}

async function summaryOf({ store, config, summarizeCall, call }: {
  store: Speicher;
  config: Konfiguration;
  summarizeCall: (call: Anruf) => Promise<Zusammenfassung | null>;
  call: Anruf;
}): Promise<Zusammenfassung | null> {
  try {
    const summary = call.summary ?? (await gespeicherteSummary(store, call.id));
    return summary
      ? { summary, actionItems: await storedActionItemTexts(store, call.id) }
      : await summarizeCall(call);
  } catch (err) {
    if (!keepsTranscriptForDiagnosis(call, config.privacy)) {
      await store.purgeTranscript(call.id);
    }
    throw err;
  }
}

const mitGrundSatz = (text: string | null, grundSatz: string | null): string => [text, grundSatz].filter(Boolean).join(" ");

async function grundSatzZu(call: Anruf, fremdeTexte: FremdeTexte): Promise<string | null> {
  if (call.direction !== "outbound") return null;
  return grundUndTerminSatz(call, fremdeTexte);
}

async function zusammenfassungMitGrund({ store, call, summary, grundSatz }: {
  store: Speicher;
  call: Anruf;
  summary: string;
  grundSatz: string | null;
}): Promise<string> {
  if (!grundSatz) return summary;
  const ergaenzt = mitGrundSatz(summary, grundSatz);
  await ergebnisSchreiben(call.id, { summary: ergaenzt, objectiveAchieved: call.objectiveAchieved }, store);
  return ergaenzt;
}

interface Fehlerangaben extends Error {
  code?: unknown;
  detail?: unknown;
  where?: unknown;
}

const fehlerText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const FEHLER_EINZELHEITEN: (keyof Fehlerangaben)[] = ["code", "detail", "where"];

function fehlerEinzelheiten(err: Fehlerangaben): string[] {
  const zeilen = FEHLER_EINZELHEITEN.filter((feld) => err[feld]).map(
    (feld) => `${feld}=${maskiereLogText(String(err[feld]))}`,
  );
  return zeilen.length ? [zeilen.join(" ")] : [];
}

async function notifySafely(store: Speicher, eintrag: { title: string; body: string; callId: string }): Promise<void> {
  try {
    await store.addNotification(eintrag.title, eintrag.body, eintrag.callId);
  } catch (err) {
    if (err instanceof Error) console.error("[notification]", err.message, ...fehlerEinzelheiten(err));
    else console.error("[notification]", String(err));
  }
}

async function abbruchErgebnisSichern({ store, call, grundSatz }: { store: Speicher; call: Anruf; grundSatz: string | null }): Promise<void> {
  if (!anbieterAbbruchAus(call.failureReason)) return;
  await ergebnisSchreiben(call.id, { summary: mitGrundSatz(null, grundSatz), objectiveAchieved: false }, store);
}

async function reportUnfinishedCall({ store, config, call, mailer, audit, messaging, texts, metrics, fremdeTexte }: Abschlusskontext & {
  texts: Texte;
  fremdeTexte: FremdeTexte;
}): Promise<void> {
  const grundSatz = await grundSatzZu(call, fremdeTexte);
  await abbruchErgebnisSichern({ store, call, grundSatz });
  if (call.transcript.length && !keepsTranscriptForDiagnosis(call, config.privacy)) {
    await store.purgeTranscript(call.id);
  }
  const target = call.direction === "outbound" ? call.to : call.from;
  await notifySafely(store, {
    title: call.status === "cancelled" ? texts.cancelledTitle : texts.failedTitle,
    body: mitGrundSatz(texts.statusBody(target, call.status, call.failureReason), grundSatz),
    callId: call.id,
  });
  await reportFailedCall({ store, config, call, mailer, audit, messaging, metrics });
}

export function makeCallFinish({
  store,
  config,
  metering,
  messaging,
  summarizeCall,
  audit,
  mailer = null,
  qualifiesAsInboxEntry = () => false,
  metrics,
  leitungsplaetze,
  budgetReservierung,
  fremdeTexte = () => Promise.resolve(null),
  nachholliste,
}: {
  store: Speicher;
  config: Konfiguration;
  metering: Metering;
  messaging: unknown;
  summarizeCall: (call: Anruf) => Promise<Zusammenfassung | null>;
  audit: Audit;
  mailer?: unknown;
  qualifiesAsInboxEntry?: (call: Anruf, settings: Einstellungen) => boolean;
  metrics: Metriken;
  leitungsplaetze?: Leitungsplaetze | null;
  budgetReservierung?: BudgetReservierung | null;
  fremdeTexte?: FremdeTexte;
  nachholliste?: { merke: (vermerk: { callId: string }) => void };
}): Abschluss {
  const finishedCalls = new Set<string>();

  function releaseReserve(call: Anruf, { wirfBeiFehler = false } = {}): Promise<unknown> {
    const freigabe = store
      .withStoreLock(() => store.releaseOutboundReserve(call))
      .then(() => budgetReservierung?.freigeben({ callId: call.id, tenantId: call.tenantId }));
    if (wirfBeiFehler) return freigabe;
    return freigabe.catch((err: unknown) => {
      console.error("[reserve] release:", fehlerText(err));
    });
  }

  async function settleBilling(call: Anruf, nachbuchung?: Nachbuchung): Promise<void> {
    if (call.billedAt) return;
    if (call.answeredAt && !endeGespeichert(call)) throw new Error("Ende nicht gespeichert");
    const meldet = config.billing.paymentEnabled && !nachbuchung?.ereignisVorhanden;
    const ereignis = meldet ? metering.recordVoiceMinuteMeter(call, nachbuchung?.occurredAt) : null;
    await Promise.all([ereignis, metering.reconcileVoiceBudget(call)]);
    await store.markBilled(call.id);
  }

  async function deliverSummary(call: Anruf, texts: Texte): Promise<void> {
    const result = await summaryOf({ store, config, summarizeCall, call });
    const aktuell = await neuGelesen(store, call);
    const grundSatz = await grundSatzZu(aktuell, fremdeTexte);
    const kept =
      keepsTranscriptForDiagnosis(call, config.privacy) || keepsForCustomer({ store, config, call: aktuell, summaryCreated: Boolean(result) });
    if (!kept) await store.purgeTranscript(call.id);
    if (!result) return;
    const who = call.direction === "outbound" ? texts.subjectOutbound(call.to) : texts.subjectInbound(call.from);
    const summary = await zusammenfassungMitGrund({ store, call: aktuell, summary: result.summary, grundSatz });
    await notifySafely(store, { title: texts.summaryTitle, body: `${who}: ${summary}`, callId: call.id });
  }

  async function finishCompletedCall(call: Anruf, texts: Texte): Promise<void> {
    const inboxWorthy = qualifiesAsInboxEntry(call, store.tenantContext(call.tenantId).settings);
    try {
      await deliverSummary(call, texts);
    } catch (err) {
      console.error("[summary]", fehlerText(err));
    } finally {
      await store.markInboxEntry(call.id, inboxWorthy);
    }
  }

  async function finishCall(call: Anruf | null | undefined): Promise<void> {
    if (!call || finishedCalls.has(call.id)) return;
    merkeAbgeschlossen(finishedCalls, call.id);
    if (lehneUnbekanntenZustandAb(call)) return;
    messeEnde(call);
    if (endeSteht(call)) leitungsplaetze?.freigeben(call.id);
    const texts = kundentext(call.language, (paket) => paket.postCall);
    const abrechnungsfehler = await settleBilling(call).then(() => null, (grund: unknown) => ({ grund }));
    if (abrechnungsfehler) nachholliste?.merke({ callId: call.id });
    await schliesseAb(call, texts);
    if (abrechnungsfehler) throw abrechnungsfehler.grund;
  }

  async function schliesseAb(call: Anruf, texts: Texte): Promise<void> {
    await store.save();
    await releaseReserve(call);
    store.save();

    if (uebergabeGescheitert(call)) {
      logGescheiterteUebergabe(call);
      if (!istOutboundElProfil(call)) {
        await reportSystematicOutage({ store, config, call, audit, messaging, mailer });
        return;
      }
    }

    if (call.status !== "completed" || !call.transcript.length) {
      await reportUnfinishedCall({ store, config, call, mailer, audit, messaging, texts, metrics, fremdeTexte });
      return;
    }

    await finishCompletedCall(call, texts);
  }

  return { finishCall, releaseReserve, settleBilling };
}
