import { AUSWERTUNG, type Auswertung } from "../begriffe/auswertung.ts";
import type { Nachbuchung } from "../billing/eingang.ts";
import { kundentext, type Textpaket } from "../i18n/kundentext.ts";
import { ergebnisZustand } from "./ergebnis-zustand.ts";
import { reportSystematicOutage } from "./outage-report.ts";
import { ergebnisSchreiben } from "./anruf-abschluss.ts";
import { AT_CAPACITY, FAILURE_REASON_BASE_TOKENS, anbieterAbbruchAus, failureReasonBase } from "../begriffe/failure-reason.ts";
import { BRIDGE_STATE, bridgeStateOf, istOutboundElProfil, uebergabeGescheitert } from "../begriffe/inbound-bridge-state.ts";
import { elevenlabsOutbound } from "../elevenlabs/registry.ts";
import { messeAnrufEnde } from "../utils/betriebsmessung.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { maskiereLogText } from "../log-maske.ts";
import { ANRUF_AKTIV, anrufZustandVon } from "../begriffe/anruf-zustand.ts";
import type { AlarmConfig } from "./outage-report.ts";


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
  auswertung?: string | null;
  billedAt: unknown;
  language?: string | undefined;
  result?: NonNullable<Parameters<typeof ergebnisZustand>[0]["result"]> | null;
  transcript: { role?: string; text?: string }[];
}

interface Zusammenfassung {
  summary?: string | null;
  actionItems: string[];
}

interface Einstellungen {
  allowSummaries?: unknown;
}

type Ergebnisspeicher = Parameters<typeof ergebnisSchreiben> extends [unknown, unknown, infer Ablage] ? Ablage : never;

interface Kundenkontext {
  settings: Einstellungen;
}

interface Speicher extends Ergebnisspeicher {
  purgeTranscript: (callId: string) => Promise<unknown>;
  transkriptGeschlossen?: (callId: string) => Promise<boolean>;
  zusammenfassungBelegen?: (callId: string) => Promise<boolean>;
  zusammenfassungVerbraucht?: (callId: string) => Promise<boolean>;
  ergebnisSchliessen: (call: Anruf, auswertung: Auswertung) => Promise<unknown>;
  addNotification: (title: string, body: string, bezug: { callId: string; reason: string | null }) => Promise<unknown>;
  tenantContext: (tenantId: string) => Kundenkontext | Promise<Kundenkontext>;
  withStoreLock: (arbeit: () => Promise<unknown>) => Promise<unknown>;
  markBilled: (callId: string) => Promise<unknown>;
  markInboxEntry: (callId: string, wuerdig: boolean) => Promise<unknown>;
  getCall?: (callId: string) => Anruf | null | undefined;
  leseCallUngebunden?: (callId: string) => Promise<Anruf | null | undefined>;
}

interface Konfiguration extends AlarmConfig {
  privacy: { retentionDays?: number };
}

interface Metering {
  recordVoiceMinuteMeter: (call: Anruf, occurredAt?: string) => unknown;
}

interface Metriken {
  logCallCapacity: (angabe: { detail: string }) => unknown;
}

interface Abschluss {
  finishCall: (call: Anruf | null | undefined, kunde?: Kundenkontext) => Promise<void>;
  settleBilling: (call: Anruf, nachbuchung?: Nachbuchung) => Promise<void>;
  abschlussNachholen: (callId: string) => Promise<void>;
  ergebnisErstellen: (callId: string, stand: { auswertbar: boolean }) => Promise<void>;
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

const endeGespeichert = (call: Anruf): boolean => call.status !== ANRUF_AKTIV && Boolean(call.endedAt);

const meldetErgebnisSchritt = (call: Anruf): boolean => Boolean(call.auswertung) && call.status === "completed";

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

async function leseAnruf(store: Speicher, callId: string): Promise<Anruf | null | undefined> {
  return store.leseCallUngebunden ? store.leseCallUngebunden(callId) : store.getCall?.(callId);
}

async function neuGelesen(store: Speicher, call: Anruf): Promise<Anruf> {
  try {
    return (await leseAnruf(store, call.id)) ?? call;
  } catch (err) {
    console.error(`[summary] Anruf neu lesen fehlgeschlagen call=${call.id}: ${fehlerText(err)}`);
    return call;
  }
}

const VERSUCH_BELEGT = Symbol("versuch-belegt");
const SCHON_GEMELDET = Symbol("schon-gemeldet");

async function versuchGescheitert(store: Speicher, callId: string): Promise<void> {
  if (await store.zusammenfassungVerbraucht?.(callId)) {
    console.log(`[summary] Versuche erschoepft, dieser Anruf bekommt keine Zusammenfassung call=${callId}`);
  }
}

async function summaryOf({ store, summarizeCall, call, kunde, belegt }: {
  store: Speicher;
  summarizeCall: (call: Anruf, kunde: Kundenkontext) => Promise<Zusammenfassung | null>;
  call: Anruf;
  kunde: Kundenkontext;
  belegt: boolean;
}): Promise<Zusammenfassung | null | typeof VERSUCH_BELEGT | typeof SCHON_GEMELDET> {
  const summary = (await leseAnruf(store, call.id))?.summary;
  if (summary && (await store.transkriptGeschlossen?.(call.id))) return SCHON_GEMELDET;
  if (!belegt && store.zusammenfassungBelegen && !(await store.zusammenfassungBelegen(call.id))) return VERSUCH_BELEGT;
  try {
    return await summarizeCall(call, kunde);
  } catch (err) {
    await versuchGescheitert(store, call.id);
    throw err;
  }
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

async function notifySafely(store: Speicher, eintrag: { title: string; body: string; callId: string; reason?: string | null }): Promise<void> {
  try {
    await store.addNotification(eintrag.title, eintrag.body, { callId: eintrag.callId, reason: eintrag.reason ?? null });
  } catch (err) {
    if (err instanceof Error) console.error("[notification]", err.message, ...fehlerEinzelheiten(err));
    else console.error("[notification]", String(err));
  }
}

const grundZu = (call: Anruf): string | null => (call.direction === "outbound" ? ergebnisZustand(call).result_reason : null);

async function abbruchErgebnisSichern({ store, call }: { store: Speicher; call: Anruf }): Promise<void> {
  if (!anbieterAbbruchAus(call.failureReason)) return;
  await ergebnisSchreiben(call.id, { objectiveAchieved: false }, store);
}

async function reportUnfinishedCall({ store, config, call, mailer, audit, messaging, texts, metrics }: Abschlusskontext & {
  texts: Texte;
}): Promise<void> {
  await abbruchErgebnisSichern({ store, call });
  if (!call.auswertung) await store.purgeTranscript(call.id);
  const aktuell = await neuGelesen(store, call);
  const target = call.direction === "outbound" ? call.to : call.from;
  await notifySafely(store, {
    title: call.status === "cancelled" ? texts.cancelledTitle : texts.failedTitle,
    body: texts.statusBody(target, call.status, call.failureReason),
    callId: call.id,
    reason: grundZu(aktuell),
  });
  await reportFailedCall({ store, config, call, mailer, audit, messaging, metrics });
}

interface Meldeauftrag {
  texts: Texte;
  kunde: Kundenkontext;
  belegt?: boolean;
}

interface CallFinishDeps {
  store: Speicher;
  config: Konfiguration;
  metering: Metering;
  messaging: unknown;
  summarizeCall: (call: Anruf, kunde: Kundenkontext) => Promise<Zusammenfassung | null>;
  audit: Audit;
  mailer?: unknown;
  qualifiesAsInboxEntry?: (call: Anruf, settings: Einstellungen) => boolean;
  metrics: Metriken;
  nachholliste?: { merke: (vermerk: { callId: string }) => void };
}

type Bewertungswege = Required<Pick<CallFinishDeps, "store" | "summarizeCall" | "qualifiesAsInboxEntry">>;

function makeDeliverSummary({ store, summarizeCall, qualifiesAsInboxEntry }: Bewertungswege) {
  async function bewerte(call: Anruf, { kunde, belegt = false }: Meldeauftrag): Promise<{ summary: string; reason: string | null } | null> {
    const inboxWorthy = qualifiesAsInboxEntry(call, kunde.settings);
    try {
      const result = await summaryOf({ store, summarizeCall, call, kunde, belegt });
      if (result === VERSUCH_BELEGT || result === SCHON_GEMELDET) return null;
      const aktuell = await neuGelesen(store, call);
      await store.purgeTranscript(call.id);
      return result && { summary: result.summary ?? "", reason: grundZu(aktuell) };
    } finally {
      await store.markInboxEntry(call.id, inboxWorthy);
    }
  }

  return async function deliverSummary(call: Anruf, auftrag: Meldeauftrag): Promise<void> {
    const bewertet = await bewerte(call, auftrag);
    if (!bewertet) return;
    const { texts } = auftrag;
    const who = call.direction === "outbound" ? texts.subjectOutbound(call.to) : texts.subjectInbound(call.from);
    await notifySafely(store, { title: texts.summaryTitle, body: `${who}: ${bewertet.summary}`, callId: call.id, reason: bewertet.reason });
  };
}

function makeErgebnisErstellen({ store, deliverSummary, qualifiesAsInboxEntry }: Pick<Bewertungswege, "store" | "qualifiesAsInboxEntry"> & {
  deliverSummary: (call: Anruf, auftrag: Meldeauftrag) => Promise<void>;
}) {
  return async function ergebnisErstellen(callId: string, { auswertbar }: { auswertbar: boolean }): Promise<void> {
    const call = await leseAnruf(store, callId);
    if (!call) return;
    const kunde = await store.tenantContext(call.tenantId);
    if (!auswertbar) {
      await store.markInboxEntry(callId, qualifiesAsInboxEntry(call, kunde.settings));
      await store.ergebnisSchliessen(call, AUSWERTUNG.NICHT_MOEGLICH);
      return;
    }
    if (!kunde.settings.allowSummaries) {
      await store.ergebnisSchliessen(call, AUSWERTUNG.FERTIG);
      return;
    }
    if (!(await store.zusammenfassungBelegen?.(callId))) return;
    try {
      await deliverSummary(call, { texts: kundentext(call.language, (paket) => paket.postCall), kunde, belegt: true });
    } catch (err) {
      console.error(`[summary] Ergebnis erstellen fehlgeschlagen call=${callId}:`, fehlerText(err));
      if (!(await store.zusammenfassungVerbraucht?.(callId))) return;
    }
    await store.ergebnisSchliessen(call, AUSWERTUNG.NICHT_MOEGLICH);
  };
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
  nachholliste,
}: CallFinishDeps): Abschluss {
  const finishedCalls = new Set<string>();
  const deliverSummary = makeDeliverSummary({ store, summarizeCall, qualifiesAsInboxEntry });

  async function settleBilling(call: Anruf, nachbuchung?: Nachbuchung): Promise<void> {
    if (call.billedAt) return;
    if (call.answeredAt && !endeGespeichert(call)) throw new Error("Ende nicht gespeichert");
    const meldet = !nachbuchung?.ereignisVorhanden;
    if (meldet) await metering.recordVoiceMinuteMeter(call, nachbuchung?.occurredAt);
    await store.markBilled(call.id);
  }

  async function abschlussNachholen(callId: string): Promise<void> {
    try {
      const call = await leseAnruf(store, callId);
      if (!call) return;
      if (call.status !== "completed" || !call.transcript.length) {
        await store.purgeTranscript(callId);
        return;
      }
      if (store.zusammenfassungBelegen && !(await store.zusammenfassungBelegen(callId))) return;
      const texts = kundentext(call.language, (paket) => paket.postCall);
      await deliverSummary(call, { texts, kunde: await store.tenantContext(call.tenantId), belegt: true });
    } catch (err) {
      await versuchGescheitert(store, callId);
      throw err;
    }
  }

  async function finishCompletedCall(call: Anruf, texts: Texte, gelesen?: Kundenkontext): Promise<void> {
    const kunde = gelesen ?? (await store.tenantContext(call.tenantId));
    try {
      await deliverSummary(call, { texts, kunde });
    } catch (err) {
      console.error("[summary]", fehlerText(err));
    }
  }

  async function finishCall(call: Anruf | null | undefined, kunde?: Kundenkontext): Promise<void> {
    if (!call || finishedCalls.has(call.id)) return;
    merkeAbgeschlossen(finishedCalls, call.id);
    if (lehneUnbekanntenZustandAb(call)) return;
    messeEnde(call);
    const texts = kundentext(call.language, (paket) => paket.postCall);
    const abrechnungsfehler = await settleBilling(call).then(() => null, (grund: unknown) => ({ grund }));
    if (abrechnungsfehler) nachholliste?.merke({ callId: call.id });
    if (!meldetErgebnisSchritt(call)) await schliesseAb(call, texts, kunde);
    if (abrechnungsfehler) throw abrechnungsfehler.grund;
  }

  async function schliesseAb(call: Anruf, texts: Texte, kunde?: Kundenkontext): Promise<void> {
    if (uebergabeGescheitert(call)) {
      logGescheiterteUebergabe(call);
      if (!istOutboundElProfil(call)) {
        await reportSystematicOutage({ store, config, call, audit, messaging, mailer });
        await store.purgeTranscript(call.id);
        return;
      }
    }

    if (call.status === "completed" && !call.transcript.length && (await store.transkriptGeschlossen?.(call.id))) return;

    if (call.status !== "completed" || !call.transcript.length) {
      await reportUnfinishedCall({ store, config, call, mailer, audit, messaging, texts, metrics });
      return;
    }

    await finishCompletedCall(call, texts, kunde);
  }

  return { finishCall, settleBilling, abschlussNachholen, ergebnisErstellen: makeErgebnisErstellen({ store, deliverSummary, qualifiesAsInboxEntry }) };
}
