import {
  type AnrufBeendetZustand,
  ELEVENLABS_HOECHSTDAUER_S,
  type GespeicherterAnruf,
  cappedEndedAtMs,
  pollProviderErrorReason,
} from "../begriffe/eingang.ts";
import { anfrage, fehlerKennung, istFristfehler } from "../utils/eingang.ts";
import { type ConvaiGespraech, type ConvaiKonto, endConversation } from "./convai.ts";
import {
  ANSWERED_REASON_NOT_ANSWERED,
  CALL_FAILED,
  answeredAnchorOutcome,
  clearAnchor,
  endeEntscheidung,
  keepAnchor,
} from "./gespraech-auswerten.ts";
import type { GespraechSichern } from "./gespraech-sichern.ts";
import { BEENDE_VERSUCH, ENDE_ANKER, nachlaufPolitikFuer } from "./nachlauf-politik.ts";
import { NICHT_ANGENOMMEN_GRUND } from "./nicht-erreicht-frist.ts";

const ANSWERED_UNCLEAR_REASON_PERMANENT_ERROR = "poll_permanent_provider_error";

const ERGEBNIS_SICHERN_FEHLER = "[el-nachlauf] Anbieter-Ergebnis nicht gesichert, Anruf wird trotzdem beendet und abgerechnet:";

export const EL_ABORT_PROVIDER_TIMEOUT_MS = 10000;

type Politik = ReturnType<typeof nachlaufPolitikFuer>;
type Anker = ReturnType<typeof keepAnchor>;
type Anrufzeiten = Pick<GespeicherterAnruf, "answeredAt" | "startedAt" | "maxDurationS">;
type Auflegen = (callId: string) => Promise<unknown>;

interface Speicher {
  leseCall: (callId: string) => Promise<GespeicherterAnruf | null>;
  recordAnsweredUnclearReason: (callId: string, grund: string) => Promise<unknown>;
}

interface Abschlussgrund {
  ende: {
    endstatus: AnrufBeendetZustand;
    zeitpunkt: string | (() => Promise<string>) | undefined;
    fehlergrund: string | null;
    auflegenAusser?: readonly string[];
  };
  auflegen: (() => Promise<unknown>) | null;
}

interface Abschlusswege<Ablage, Fertig, Abrechnen, Rechnung> {
  store: Ablage;
  finishCall: Fertig;
  terminateAndBillCall: Abrechnen;
  billThunk: Rechnung;
}

export interface Beendeteile<Ablage extends Speicher, Fertig, Abrechnen, Rechnung> extends Abschlusswege<Ablage, Fertig, Abrechnen, Rechnung> {
  konto: () => ConvaiKonto;
  beendeAnruf: (call: Pick<GespeicherterAnruf, "id">, grund: Abschlussgrund, wege: Abschlusswege<Ablage, Fertig, Abrechnen, Rechnung>) => Promise<void>;
  endCarrierCall: Auflegen;
  persistProviderResult: GespraechSichern["persistProviderResult"];
  stimmenAnzahlFuer: (callId: string) => Promise<number | null>;
  fetchConversationSoft: (conversationId: string, callId: string, timeoutMs: number) => Promise<{ conversation: ConvaiGespraech | null }>;
}

interface Beenden {
  callId: string;
  nowMs: number;
}

export interface GespraechBeenden {
  endActiveCall: (callId: string) => Promise<void>;
  finishWithoutProviderResult: (auftrag: Beenden & { failureReason: string }) => Promise<void>;
  finishNichtErreicht: (auftrag: Beenden) => Promise<void>;
  finishOnPermanentError: (auftrag: Beenden & { providerStatus: number | null }) => Promise<void>;
  finishFromConversation: (auftrag: Beenden & { conversation: ConvaiGespraech }) => Promise<void>;
}

function gekapptesEndeIso(call: Anrufzeiten, nowMs: number): string {
  return new Date(cappedEndedAtMs(call, nowMs, ELEVENLABS_HOECHSTDAUER_S)).toISOString();
}

const TRAEGER_ANKER_BLEIBT = keepAnchor(null);
const ankerFuerPolitik = (politik: Politik, anbieterAnker: Anker): Anker =>
  politik.ankerNachziehen ? anbieterAnker : TRAEGER_ANKER_BLEIBT;

export function endeZeitpunktFuer({
  store,
  callId,
  politik,
  nowMs,
}: Beenden & { store: { leseCall: (callId: string) => Promise<Anrufzeiten | null | undefined> }; politik: Pick<Politik, "endeAnker"> }): (() => Promise<string>) | undefined {
  if (politik.endeAnker !== ENDE_ANKER.CARRIER_ENDE) return undefined;
  return async () => {
    const call = await store.leseCall(callId);
    if (!call) throw new Error(`Anruf fuer den Endezeitpunkt nicht gefunden: call=${callId}`);
    return gekapptesEndeIso(call, nowMs);
  };
}

async function vermerkeAnkerGrund(store: Speicher, callId: string, anchor: Anker): Promise<void> {
  if (!anchor.unclearReason) return;
  await store.recordAnsweredUnclearReason(callId, anchor.unclearReason);
  console.error(`[el-outbound] Buchungsanker ohne Anbieter-Dauer (call=${callId}): ${anchor.unclearReason}`);
}

async function deleteConversationAtProvider(account: ConvaiKonto, callId: string, conversationId: string): Promise<void> {
  const { accepted, status } = await endConversation({
    fetchImpl: anfrage,
    account,
    conversationId,
    timeoutMs: EL_ABORT_PROVIDER_TIMEOUT_MS,
  });
  if (!accepted)
    console.warn(`[el-outbound] Loeschversuch beim Anbieter fehlgeschlagen (call=${callId}) status=${String(status)}`);
}

const ohneStimmenAnzahl = (): Promise<null> => Promise.resolve(null);

export function macheGespraechBeenden<Ablage extends Speicher, Fertig, Abrechnen, Rechnung>({
  store,
  konto,
  beendeAnruf,
  finishCall,
  terminateAndBillCall,
  billThunk,
  endCarrierCall,
  persistProviderResult,
  stimmenAnzahlFuer,
  fetchConversationSoft,
}: Beendeteile<Ablage, Fertig, Abrechnen, Rechnung>): GespraechBeenden {
  const beende = (callId: string, grund: Abschlussgrund): Promise<void> =>
    beendeAnruf({ id: callId }, grund, { store, finishCall, terminateAndBillCall, billThunk });

  async function saveProviderResultIfFetched(call: GespeicherterAnruf, conversationId: string): Promise<void> {
    const { conversation } = await fetchConversationSoft(conversationId, call.id, EL_ABORT_PROVIDER_TIMEOUT_MS);
    if (!conversation) return;
    await persistProviderResult({ callId: call.id, conversation, stimmenAnzahlFuer: ohneStimmenAnzahl });
    await vermerkeAnkerGrund(store, call.id, ankerFuerPolitik(nachlaufPolitikFuer(call), answeredAnchorOutcome(call.endedAt, conversation)));
  }

  async function endActiveCall(callId: string): Promise<void> {
    const call = await store.leseCall(callId);
    if (!call?.elevenlabsConversationId) return;
    await saveProviderResultIfFetched(call, call.elevenlabsConversationId);
    await deleteConversationAtProvider(konto(), callId, call.elevenlabsConversationId);
  }

  async function finishWithoutProviderResult({ callId, nowMs, failureReason }: Beenden & { failureReason: string }): Promise<void> {
    const call = await store.leseCall(callId);
    if (!call) return;
    const ueberTraeger = nachlaufPolitikFuer(call).beendeVersuch === BEENDE_VERSUCH.TRAEGER;
    const auflegen = ueberTraeger ? endCarrierCall : endActiveCall;
    await beende(callId, {
      ende: {
        endstatus: CALL_FAILED,
        zeitpunkt: gekapptesEndeIso(call, nowMs),
        fehlergrund: failureReason,
        ...(ueberTraeger ? { auflegenAusser: [] } : {}),
      },
      auflegen: () => auflegen(callId),
    });
  }

  async function sichereErgebnis(callId: string, conversation: ConvaiGespraech): Promise<void> {
    try {
      await persistProviderResult({ callId, conversation, stimmenAnzahlFuer });
    } catch (fehler) {
      if (istFristfehler(fehler)) throw fehler;
      console.error(ERGEBNIS_SICHERN_FEHLER, `(call=${callId})`, fehlerKennung(fehler));
    }
  }

  return {
    endActiveCall,
    finishWithoutProviderResult,
    async finishNichtErreicht(auftrag) {
      await vermerkeAnkerGrund(store, auftrag.callId, clearAnchor(ANSWERED_REASON_NOT_ANSWERED));
      await finishWithoutProviderResult({ ...auftrag, failureReason: NICHT_ANGENOMMEN_GRUND });
    },
    async finishOnPermanentError({ callId, nowMs, providerStatus }) {
      const politik = nachlaufPolitikFuer(await store.leseCall(callId));
      await vermerkeAnkerGrund(store, callId, ankerFuerPolitik(politik, clearAnchor(ANSWERED_UNCLEAR_REASON_PERMANENT_ERROR)));
      await finishWithoutProviderResult({ callId, nowMs, failureReason: pollProviderErrorReason(providerStatus) });
    },
    async finishFromConversation({ callId, nowMs, conversation }) {
      const call = await store.leseCall(callId);
      const politik = nachlaufPolitikFuer(call);
      await sichereErgebnis(callId, conversation);
      const vorlaeufig = ankerFuerPolitik(politik, answeredAnchorOutcome(new Date(nowMs).toISOString(), conversation));
      const { grund, status } = endeEntscheidung(call, vorlaeufig, conversation);
      await vermerkeAnkerGrund(store, callId, vorlaeufig);
      await beende(callId, {
        ende: { endstatus: status, zeitpunkt: endeZeitpunktFuer({ store, callId, politik, nowMs }), fehlergrund: grund },
        auflegen: null,
      });
    },
  };
}
