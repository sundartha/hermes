import { liesRestsekunden } from "../billing/eingang.ts";
import type { RestminutenSpeicher } from "../billing/eingang.ts";
import {
  BOOTSTRAP_TENANT_ID,
  ELEVENLABS_HOECHSTDAUER_S,
  MINUTEN_LESEN_FRIST_MS,
  type AnrufZustand,
  ANRUF_AKTIV,
  START_UNKLAR_REASON,
  elevenLabsWaehlt,
  gespraechBegann,
} from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import {
  ergebnisOderNull,
  imHintergrund,
  MS_PER_MINUTE,
  VERSAEUMTE_FRIST,
  zaehleFristVersaeumt,
  jetztDatum,
  jetztMs,
} from "../utils/eingang.ts";
import { callMaxDurationMs as computeMaxDurationMs } from "./call-duration.ts";
import { beendeAnruf } from "./anruf-abschluss.ts";
import type { Endespeicher } from "./anruf-abschluss.ts";
import { auflegenNachEnde, elevenLabsHangUpAction, vermerkeFehlergrund } from "./call-termination.ts";
import type { Anspruchsspeicher } from "./ende-anspruch.ts";
import type { AbrechnungsSchritt, EndeSchritt } from "./call-termination.ts";
import { inDatenbankBeendet } from "./reattach.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";
import { zeitenLautElevenLabs } from "./elevenlabs-waehlt.ts";
import type { AnbieterGespraech } from "./elevenlabs-waehlt.ts";

export const CAP_FAILURE_REASON = "max-duration-cap";

const NICHT_ERREICHT_REASON = "no-answer";

const ZOMBIE_ALTER_MINUTEN = 10;

const ZOMBIE_ALTER_MS = ZOMBIE_ALTER_MINUTEN * MS_PER_MINUTE;

export const BUDGET_FAILURE_REASON = "budget-exhausted";

export const BUDGET_TERMINATION_ORIGIN = Object.freeze({
  REATTACH: "re-attach",
  WATCHDOG: "wache",
});

const EL_ENDE_FEHLER = "[fristen] EL-Konversation loeschen fehlgeschlagen:";

const LESE_FEHLER = "[max-duration] Anruf nicht lesbar:";

const FRIST_FEHLER = "[fristen] Hoechstdauer-Frist schreiben fehlgeschlagen:";

interface Call {
  id: string;
  status: AnrufZustand;
  elevenlabsConversationId?: string | null;
  bridgedAt?: string | null;
  startedAt?: string | null;
  answeredAt?: string | null;
  tenantId: string;
  twilioSid: string;
  maxDurationS?: number;
  direction?: string;
  callControlId?: string | null;
  elCallControlId?: string | null;
}

interface FristEintrag {
  callId: string;
  tenantId: string;
  faelligAt: string;
}

type FristSchreiber = (frist: FristEintrag) => Promise<unknown>;

interface Store extends Endespeicher, Partial<Anspruchsspeicher>, RestminutenSpeicher {
  getCall: (callId: string) => Call | null | undefined;
  anrufHierBewacht?: (callId: string) => boolean;
  bewachteAnrufe: () => Call[];
  leseCall?: (callId: string) => Promise<Call | null | undefined>;
  attachActiveCall: (callId: string, optionen?: { mandant: string }) => Promise<Call | null | undefined>;
  setzeHoechstdauerFrist?: FristSchreiber;
}

type HangUp = (() => Promise<unknown>) | null | undefined;

interface TerminateRequest {
  callId: string;
  providerCallSid: string;
  status: AnrufZustand;
  failureReason: string;
}

type TerminateActiveCall = (request: TerminateRequest) => Promise<void>;
interface ReattachResult {
  call?: Call | null;
}

interface CallLifecycleDeps {
  store: Store;
  config: {
    billing: { minutenJeTarif: MinutenJeTarif };
  };
  finishCall: unknown;
  auflegen: LeitungAuflegen;
  terminateAndBillCall: (request: {
    persistEnd: EndeSchritt;
    hangUp: HangUp;
    bill: AbrechnungsSchritt;
    callId: string;
  }) => Promise<void>;
  hangUpAction: (auflegen: LeitungAuflegen, call: Call, providerCallSid?: string) => HangUp;
  billThunk: (finishCall: unknown, store: Store, callId: string) => AbrechnungsSchritt;
  endActiveCall: ((callId: string) => Promise<unknown>) | null | undefined;
  holeGespraech: (call: Call) => Promise<AnbieterGespraech | null>;
  reattachActiveCallCore: (callId: string, options: Record<string, unknown>) => Promise<ReattachResult>;
  cappedEndedAtMs: (call: Call, endeMs: number, capS: number) => number;
  classifyCallTime: (call: Call, nowMs: number, capS: number) => { remaining: number; expired: boolean };
}

interface CallLifecycle {
  armMaxDurationTimer: (call: Call, providerCallSid: string) => void;
  reattachActiveCall: (callId: string) => Promise<ReattachResult>;
  terminateExpiredCall: (call: Call) => Promise<void>;
  beendeNichtAbgehoben: (call: Call) => Promise<void>;
  beendeGescheitertenStart: (call: Call, fehlergrund: string) => Promise<void>;
  terminateOverBudgetExpired: (call: Call) => Promise<void>;
  minutenErschoepft: (mandant: { tenantId: string }) => Promise<boolean>;
  abgelaufeneAktive: () => Call[];
}

function callMaxDurationMs(call: Call): number {
  return computeMaxDurationMs(call, ELEVENLABS_HOECHSTDAUER_S);
}

interface FristZiel {
  schreibe: (frist: FristEintrag) => Promise<unknown> | undefined;
  fehlerText: string;
}

function schreibeFrist({ schreibe, fehlerText }: FristZiel, call: Call, ms: number): void {
  const faelligAt = new Date(jetztMs() + ms).toISOString();
  imHintergrund(
    () => schreibe({ callId: call.id, tenantId: call.tenantId, faelligAt }),
    (fehler) => {
      console.error(fehlerText, call.id, String(fehler));
    },
  );
}

async function loescheElKonversation(call: Call, endActiveCall: CallLifecycleDeps["endActiveCall"]): Promise<void> {
  if (!call.elevenlabsConversationId || !endActiveCall || elevenLabsWaehlt(call)) return;
  await endActiveCall(call.id).catch((fehler: unknown) => {
    console.error(EL_ENDE_FEHLER, call.id, Reflect.get(Object(fehler), "message"));
  });
}

async function loescheOhneAuflegeweg(
  call: Call,
  { store, hangUpAction, auflegen, endActiveCall }: Pick<CallLifecycleDeps, "store" | "hangUpAction" | "auflegen" | "endActiveCall">,
  grund: string,
): Promise<void> {
  const weg = hangUpAction(auflegen, call, call.twilioSid) ?? elevenLabsHangUpAction(endActiveCall, call);
  if (weg) return;
  const geschrieben = vermerkeFehlergrund({ store, callId: call.id, reason: grund });
  await loescheElKonversation(call, endActiveCall);
  await geschrieben;
}

function nochBewacht(store: Store, callId: string, hierBewacht: boolean | undefined): boolean {
  return hierBewacht ?? store.getCall(callId)?.status === ANRUF_AKTIV;
}

function abgelaufeneVon(store: Store, classifyCallTime: CallLifecycleDeps["classifyCallTime"]): Call[] {
  const nowMs = jetztMs();
  return store.bewachteAnrufe().filter((call) => classifyCallTime(call, nowMs, ELEVENLABS_HOECHSTDAUER_S).expired);
}

function readCall(store: Store, callId: string): Promise<Call | null | undefined> | Call | null | undefined {
  return store.leseCall ? store.leseCall(callId) : store.getCall(callId);
}

async function readCallOrNull(store: Store, callId: string): Promise<{ call: Call | null | undefined } | null> {
  try {
    return { call: await readCall(store, callId) };
  } catch (err) {
    console.error(LESE_FEHLER, callId, Reflect.get(Object(err), "message"));
    return null;
  }
}

function makeMinutenPruefung({
  store, minutenJeTarif, terminateActiveCall,
}: { store: Store; minutenJeTarif: () => MinutenJeTarif; terminateActiveCall: TerminateActiveCall }) {
  async function minutenErschoepft({ tenantId }: { tenantId: string }): Promise<boolean> {
    if (tenantId === BOOTSTRAP_TENANT_ID) return false;
    const lesen = liesRestsekunden({ store, minutenJeTarif: minutenJeTarif(), tenantId, jetztMs: jetztMs() });
    return ((await ergebnisOderNull(lesen, MINUTEN_LESEN_FRIST_MS)) ?? 0) <= 0;
  }

  async function terminateOverBudgetCall(
    { callId, providerCallSid, origin }: { callId: string; providerCallSid: string; origin: string },
  ): Promise<void> {
    console.warn(`[minuten] ${origin}: Restminuten aufgebraucht (call=${callId}) -> terminalisiert`);
    await terminateActiveCall({
      callId, providerCallSid, status: "completed", failureReason: BUDGET_FAILURE_REASON,
    });
  }

  return { minutenErschoepft, terminateOverBudgetCall };
}

async function beendeUeberBudgetOhneWeg(
  call: Call,
  ohneWeg: (call: Call, grund: string) => Promise<void>,
  { terminateOverBudgetCall }: Pick<ReturnType<typeof makeMinutenPruefung>, "terminateOverBudgetCall">,
): Promise<void> {
  await ohneWeg(call, BUDGET_FAILURE_REASON);
  const { id: callId, twilioSid: providerCallSid } = call;
  await terminateOverBudgetCall({ callId, providerCallSid, origin: BUDGET_TERMINATION_ORIGIN.WATCHDOG });
}

function makeEndeErmittlung({ holeGespraech, cappedEndedAtMs }: Pick<CallLifecycleDeps, "holeGespraech" | "cappedEndedAtMs">) {
  const endeAnDerGrenze = (call: Call): string =>
    new Date(cappedEndedAtMs(call, jetztMs(), ELEVENLABS_HOECHSTDAUER_S)).toISOString();

  async function endeLautElevenLabs(call: Call, grenzeUm: string) {
    if (!elevenLabsWaehlt(call)) return null;
    const zeiten = zeitenLautElevenLabs({ call, grenzeUm, gespraech: await holeGespraech(call) });
    return zeiten && { endstatus: "completed" as const, fehlergrund: null, abgehobenUm: zeiten.abgehobenUm, zeitpunkt: zeiten.beendetUm };
  }

  return { endeAnDerGrenze, endeLautElevenLabs };
}

export function makeCallLifecycle({
  store, config, finishCall, auflegen, terminateAndBillCall, hangUpAction, billThunk,
  endActiveCall, holeGespraech, reattachActiveCallCore, cappedEndedAtMs, classifyCallTime,
}: CallLifecycleDeps): CallLifecycle {
  const { endeAnDerGrenze, endeLautElevenLabs } = makeEndeErmittlung({ holeGespraech, cappedEndedAtMs });

  async function terminateActiveCall({ callId, providerCallSid, status, failureReason }: TerminateRequest): Promise<void> {
    try {
      const gelesen = await readCallOrNull(store, callId);
      if (!gelesen) return;
      const { call } = gelesen;
      if (call?.status !== ANRUF_AKTIV) return;
      const grenzeUm = endeAnDerGrenze(call);
      const frueheresEnde = await endeLautElevenLabs(call, grenzeUm);
      const hierBewacht = store.anrufHierBewacht?.(callId);
      if (await inDatenbankBeendet(callId, store.attachActiveCall, call.tenantId)) {
        if (nochBewacht(store, callId, hierBewacht)) {
          const ende = { endstatus: status, fehlergrund: failureReason, zeitpunkt: jetztDatum().toISOString() };
          await beendeAnruf({ id: callId }, { ende }, { store });
        }
        return;
      }
      const ende = frueheresEnde ?? { endstatus: status, fehlergrund: failureReason, zeitpunkt: grenzeUm, grundVorAnspruch: true };
      await beendeAnruf(
        { id: callId },
        {
          ende: { ...ende, auflegenAusser: [] },
          auflegen: auflegenNachEnde(call, (mitBeinen) =>
            hangUpAction(auflegen, mitBeinen, providerCallSid) ?? elevenLabsHangUpAction(endActiveCall, mitBeinen),
          ),
        },
        { store, finishCall, terminateAndBillCall, billThunk },
      );
    } catch (err) {
      console.error("[max-duration] Terminalisierung fehlgeschlagen:", Reflect.get(Object(err), "message"));
    }
  }

  async function terminateCappedCall(callId: string, providerCallSid: string, status: AnrufZustand): Promise<void> {
    await terminateActiveCall({ callId, providerCallSid, status, failureReason: CAP_FAILURE_REASON });
  }

  const minuten = makeMinutenPruefung({
    store, minutenJeTarif: () => config.billing.minutenJeTarif, terminateActiveCall,
  });

  const ohneWeg = (call: Call, grund: string) =>
    loescheOhneAuflegeweg(call, { store, hangUpAction, auflegen, endActiveCall }, grund);

  async function terminateExpiredCall(call: Call): Promise<void> {
    if (gespraechBegann(call)) zaehleFristVersaeumt(VERSAEUMTE_FRIST.abschluss);
    await ohneWeg(call, CAP_FAILURE_REASON);
    const zombie = classifyCallTime(call, jetztMs() - ZOMBIE_ALTER_MS, ELEVENLABS_HOECHSTDAUER_S).expired;
    await terminateCappedCall(call.id, call.twilioSid, zombie ? "failed" : "completed");
  }

  async function beendeOhneAbhebemeldung(
    call: Call,
    ende: { endstatus: AnrufZustand; fehlergrund: string | null; zeitpunkt: string; abgehobenUm?: string },
  ): Promise<void> {
    await beendeAnruf(
      { id: call.id },
      {
        ende: { ...ende, auflegenAusser: [] },
        auflegen: auflegenNachEnde(call, (mitBeinen) => hangUpAction(auflegen, mitBeinen, undefined)),
      },
      { store, finishCall, terminateAndBillCall, billThunk },
    );
  }

  async function beendeGescheitertenStart(call: Call, fehlergrund: string): Promise<void> {
    await beendeOhneAbhebemeldung(call, { endstatus: "failed", fehlergrund, zeitpunkt: jetztDatum().toISOString() });
  }

  async function beendeNichtAbgehoben(angebunden: Call): Promise<void> {
    const gefuehrt = await endeLautElevenLabs(angebunden, endeAnDerGrenze(angebunden));
    const call = await readCall(store, angebunden.id);
    if (!call || call.answeredAt) return;
    if (gefuehrt) return beendeOhneAbhebemeldung(call, gefuehrt);
    await beendeGescheitertenStart(call, call.callControlId ? NICHT_ERREICHT_REASON : START_UNKLAR_REASON);
  }

  const terminateOverBudgetExpired = (call: Call) => beendeUeberBudgetOhneWeg(call, ohneWeg, minuten);

  function scheduleMaxDurationEnd(call: Call, providerCallSid: string, ms: number): void {
    const abgehobenMs = Date.parse(call.answeredAt ?? "");
    const bisFrist = Number.isFinite(abgehobenMs) ? Math.max(0, abgehobenMs + ms - jetztMs()) : ms;
    schreibeFrist({ schreibe: (frist) => store.setzeHoechstdauerFrist?.(frist), fehlerText: FRIST_FEHLER }, call, bisFrist);
  }

  function armMaxDurationTimer(call: Call, providerCallSid: string): void {
    if (!call.maxDurationS) return;
    scheduleMaxDurationEnd(call, providerCallSid, callMaxDurationMs(call));
  }

  async function reattachActiveCall(callId: string): Promise<ReattachResult> {
    const result = await reattachActiveCallCore(callId, {
      attachActiveCall: store.attachActiveCall, maxCallDurationS: ELEVENLABS_HOECHSTDAUER_S,
      terminateCappedCall, scheduleMaxDurationEnd,
      budgetAxisFor: minuten.minutenErschoepft,
      terminateOverBudgetCall: (id: string, providerCallSid: string) =>
        minuten.terminateOverBudgetCall({ callId: id, providerCallSid, origin: BUDGET_TERMINATION_ORIGIN.REATTACH }),
    });
    return result;
  }

  return {
    abgelaufeneAktive: () => abgelaufeneVon(store, classifyCallTime), armMaxDurationTimer, reattachActiveCall,
    terminateExpiredCall, beendeNichtAbgehoben, beendeGescheitertenStart, terminateOverBudgetExpired,
    minutenErschoepft: minuten.minutenErschoepft,
  };
}
