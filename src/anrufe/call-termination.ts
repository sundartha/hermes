import { type BeendeterAnruf, type GespeicherterAnruf, BRIDGE_STATE, bridgeStateOf, elevenLabsWaehlt } from "../begriffe/eingang.ts";
import { imHintergrund } from "../utils/eingang.ts";
import type { LeitungAuflegen } from "./leitung-auflegen.ts";

type CallRef = Pick<GespeicherterAnruf, "id" | "costProfile" | "answeredAt" | "elevenlabsConversationId" | "elFallbackAt">;

type Call = Pick<GespeicherterAnruf, "id" | "tenantId" | "provider" | "callControlId" | "elCallControlId">;

export type HangUp = ((beendet?: BeendetesErgebnis) => Promise<unknown>) | null | undefined;

export type BeendetesErgebnis = BeendeterAnruf | null | undefined;

export type EndeSchritt = () => BeendetesErgebnis | Promise<BeendetesErgebnis> | Promise<void>;

export type AbrechnungsSchritt = (beendet?: BeendetesErgebnis) => void | Promise<void>;

export type HangUpFehler = (fehler: unknown) => void;

export interface VoiceControl {
  endCall: (providerCallSid: string) => Promise<unknown>;
  endCallViaCallControl: (callControlId: string) => Promise<unknown>;
}

interface TerminateRequest {
  persistEnd: EndeSchritt;
  hangUp?: HangUp;
  bill: AbrechnungsSchritt;
  onHangUpError?: HangUpFehler | undefined;
  callId?: string | null;
}

export type BeendeUndRechneAb = (anfrage: TerminateRequest) => Promise<void>;

export interface Abrechnungsverfolgung {
  terminateAndBillCall: BeendeUndRechneAb;
  warteAufOffeneAbrechnungen: () => Promise<void>;
}

export function erzeugeAbrechnungsverfolgung(): Abrechnungsverfolgung {
  const offeneAbrechnungen = new Set<Promise<void>>();

  async function warteAufOffeneAbrechnungen(): Promise<void> {
    await Promise.allSettled([...offeneAbrechnungen]);
  }

  function verfolgeAbrechnung(bill: AbrechnungsSchritt, callId: string | null | undefined, beendet: BeendetesErgebnis): void {
    const meldeFehler = (fehler: unknown) => {
      const meldung: unknown = Reflect.get(Object(fehler), "message");
      console.error(`[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId ?? "unbekannt"}):`, meldung);
    };
    imHintergrund(
      () => {
        const lauf = (async () => bill(beendet))();
        const abrechnung: Promise<void> = lauf.catch(meldeFehler).finally(() => offeneAbrechnungen.delete(abrechnung));
        offeneAbrechnungen.add(abrechnung);
        return lauf;
      },
      () => undefined,
    );
  }

  async function terminateAndBillCall({
    persistEnd,
    hangUp,
    bill,
    onHangUpError,
    callId,
  }: TerminateRequest): Promise<void> {
    if (typeof bill !== "function")
      throw new TypeError("terminateAndBillCall: bill (Settlement) ist Pflicht - kein Function uebergeben");
    let beendet: BeendetesErgebnis;
    try {
      beendet = (await persistEnd()) ?? undefined;
    } finally {
      if (hangUp) {
        try {
          await hangUp(beendet);
        } catch (fehler) {
          onHangUpError?.(fehler);
        }
      }
    }
    if (beendet) verfolgeAbrechnung(bill, callId, beendet);
  }

  return { terminateAndBillCall, warteAufOffeneAbrechnungen };
}

function abhebezeitVon(beendet: unknown): string | undefined {
  if (typeof beendet !== "object" || !beendet) return undefined;
  const anruf: unknown = Reflect.get(beendet, "call") ?? beendet;
  const abgehoben: unknown = typeof anruf === "object" && anruf ? Reflect.get(anruf, "answeredAt") : undefined;
  return typeof abgehoben === "string" ? abgehoben : undefined;
}

function mitAbhebezeit(zeile: unknown, beendet: unknown): unknown {
  const abgehoben = abhebezeitVon(beendet);
  if (typeof zeile !== "object" || !zeile || !abgehoben || Reflect.get(zeile, "answeredAt")) return zeile;
  return { ...zeile, answeredAt: abgehoben };
}

export function billThunk(
  finishCall: (call: unknown) => void | Promise<void>,
  store: { getCall: (callId: string) => unknown; leseCallUngebunden?: (callId: string) => unknown },
  callId: string,
): AbrechnungsSchritt {
  return (beendet) => {
    const fertigMit = (gelesen: unknown) => finishCall(mitAbhebezeit(gelesen, beendet));
    const lese = () => (store.leseCallUngebunden ? store.leseCallUngebunden(callId) : store.getCall(callId));
    const zeile = lese();
    return zeile instanceof Promise ? zeile.catch(lese).then(fertigMit) : fertigMit(zeile);
  };
}

export type Auflegeergebnis = "kein-weg" | readonly PromiseSettledResult<unknown>[];

type Auflegeauftrag = { beine: readonly (string | null | undefined)[] } & (
  | { steuerung: Pick<VoiceControl, "endCallViaCallControl">; sid?: undefined }
  | { steuerung: VoiceControl; sid: string | null | undefined }
);

export async function legeAnrufAuf(auftrag: Auflegeauftrag): Promise<Auflegeergebnis> {
  const beine = auftrag.beine.flatMap((bein) => (bein ? [bein] : []));
  if (beine.length)
    return Promise.allSettled(beine.map(async (bein) => auftrag.steuerung.endCallViaCallControl(bein)));
  if (!auftrag.sid) return "kein-weg";
  const { steuerung, sid } = auftrag;
  return Promise.allSettled([(async () => steuerung.endCall(sid))()]);
}

export function wirfAuflegefehler(ergebnis: Auflegeergebnis): void {
  if (ergebnis === "kein-weg") return;
  const gescheitert = ergebnis.find((auflegung) => auflegung.status === "rejected");
  if (gescheitert) throw gescheitert.reason;
}

export function hangUpAction(auflegen: LeitungAuflegen, call: Call, providerCallSid?: string | null): HangUp {
  const beine = [call.callControlId, call.elCallControlId].flatMap((bein) => (bein ? [bein] : []));
  const bezug = { id: call.id, tenantId: call.tenantId, provider: call.provider };
  if (beine.length)
    return async () => {
      const ergebnis = await Promise.allSettled(beine.map((leitung) => auflegen.legeAuf({ call: bezug, leitung, weg: "callControl" })));
      wirfAuflegefehler(ergebnis);
    };
  if (providerCallSid) return async () => auflegen.legeAuf({ call: bezug, leitung: providerCallSid, weg: "texml" });
  return null;
}

type Beine = Partial<Pick<GespeicherterAnruf, "callControlId" | "elCallControlId">>;

export function auflegenNachEnde<Gelesen extends Beine>(call: Gelesen, wegFuer: (mitBeinen: Gelesen) => HangUp): NonNullable<HangUp> {
  return async (beendet) => {
    const callControlId = beendet?.callControlId ?? call.callControlId;
    const elCallControlId = beendet?.elCallControlId ?? call.elCallControlId;
    return wegFuer({ ...call, callControlId, elCallControlId })?.(beendet);
  };
}

export function elevenLabsHangUpAction(
  endActiveCall: ((callId: string) => Promise<unknown>) | null | undefined,
  call: CallRef,
): HangUp {
  if (!call.elevenlabsConversationId || typeof endActiveCall !== "function") return null;
  if (elevenLabsWaehlt(call)) return null;
  if (bridgeStateOf(call) !== BRIDGE_STATE.KEIN_EL_INBOUND) return null;
  return () => endActiveCall(call.id);
}

interface Grundvermerk<Grund extends string | null> {
  store: { recordFailureReason: (callId: string, reason: Grund) => unknown };
  callId: string;
  reason: Grund;
}

const protokolliereGrundfehler = (callId: string) => (fehler: unknown) => {
  const meldung: unknown = Reflect.get(Object(fehler), "message");
  console.error(`[anrufe] Fehlergrund schreiben fehlgeschlagen call=${callId}:`, meldung);
};

export async function vermerkeFehlergrund<Grund extends string | null>({
  store,
  callId,
  reason,
  beiFehler = protokolliereGrundfehler(callId),
}: Grundvermerk<Grund> & { beiFehler?: (fehler: unknown) => void }): Promise<void> {
  try {
    await store.recordFailureReason(callId, reason);
  } catch (fehler) {
    beiFehler(fehler);
  }
}

export function persistEndMitErgebnis<Grund extends string | null>({
  endCall,
  ...vermerk
}: Grundvermerk<Grund> & { endCall: EndeSchritt }): () => Promise<BeendetesErgebnis> {
  return async () => {
    const geschrieben = vermerkeFehlergrund(vermerk);
    const beendet = await endCall();
    await geschrieben;
    return beendet ?? undefined;
  };
}

