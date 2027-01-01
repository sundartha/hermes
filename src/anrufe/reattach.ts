import {
  type AnrufZustand,
  type GespeicherterAnruf,
  ANRUF_AKTIV,
  callLimitMs,
  classifyCallTime,
} from "../begriffe/eingang.ts";
import { makeKeyedSingleFlight, jetztMs } from "../utils/eingang.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "twilioSid" | "status" | "answeredAt" | "startedAt" | "maxDurationS">;

interface ReattachAbhaengigkeiten {
  attachActiveCall: (callId: string) => Promise<Anruf | null | undefined>;
  maxCallDurationS: number;
  terminateCappedCall: (callId: string, sid: Anruf["twilioSid"], status: AnrufZustand) => Promise<unknown>;
  scheduleMaxDurationEnd: (call: Anruf, sid: Anruf["twilioSid"], hoechstdauerMs: number) => unknown;
  budgetAxisFor: (call: Anruf) => unknown;
  terminateOverBudgetCall: (callId: string, sid: Anruf["twilioSid"]) => Promise<unknown>;
}

interface ReattachErgebnis {
  call: Anruf | null;
  logUnknown?: boolean;
  fehlgeschlagen?: boolean;
}

export const reattachActiveCall = makeKeyedSingleFlight(runReattach);

async function runReattach(
  callId: string,
  {
    attachActiveCall,
    maxCallDurationS,
    terminateCappedCall,
    scheduleMaxDurationEnd,
    budgetAxisFor,
    terminateOverBudgetCall,
  }: ReattachAbhaengigkeiten,
): Promise<ReattachErgebnis> {
  let call: Anruf | null | undefined;
  try {
    call = await attachActiveCall(callId);
  } catch {
    return { call: null, logUnknown: false, fehlgeschlagen: true };
  }
  if (call?.status !== ANRUF_AKTIV) return { call: null, logUnknown: true };
  const { expired } = classifyCallTime(call, jetztMs(), maxCallDurationS);
  if (expired) {
    await terminateCappedCall(call.id, call.twilioSid, "failed");
    return { call: null, logUnknown: false };
  }
  if (await budgetAxisFor(call)) {
    await terminateOverBudgetCall(call.id, call.twilioSid);
    return { call: null, logUnknown: false };
  }
  const abAbheben = { ...call, answeredAt: call.answeredAt ?? call.startedAt };
  scheduleMaxDurationEnd(abAbheben, call.twilioSid, callLimitMs(call, maxCallDurationS));
  return { call };
}

export async function uebernehmeOhneArmierung<Gelesen extends Pick<Anruf, "status">>(
  callId: string,
  attachActiveCall: (callId: string) => Promise<Gelesen | null | undefined>,
): Promise<Gelesen | null> {
  const call = await attachActiveCall(callId);
  return call?.status === ANRUF_AKTIV ? call : null;
}

export async function inDatenbankBeendet(
  callId: string,
  attachActiveCall: (callId: string, optionen: { mandant: string }) => Promise<Pick<Anruf, "status"> | null | undefined>,
  mandant: string,
): Promise<boolean> {
  try {
    return (await uebernehmeOhneArmierung(callId, (id) => attachActiveCall(id, { mandant }))) === null;
  } catch {
    return false;
  }
}
