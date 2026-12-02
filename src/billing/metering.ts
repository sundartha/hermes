import { config as defaultConfig } from "../config.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { callStartAnchorMs, carrierEndMsOf, chargeAnchorsOfUsage, numbersDueForMonthMeter } from "../store/state-ops.js";
import { tariffCentsPerMin } from "../telephony/outbound-gates.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";
import { KOSTENPROFIL } from "./kostenarten.ts";

interface Tarifanruf {
  to: string;
  from: string;
  direction?: string | undefined;
  costProfile?: string | undefined;
}

interface Minutenanruf {
  answeredAt?: string | null | undefined;
  endedAt?: string | null | undefined;
}

type Anruf = Tarifanruf & Minutenanruf & { id: string; tenantId: string; estimatedCostCents?: number | null | undefined };

interface Verbrauchsereignis {
  id?: string;
  tenantId: string;
  callId?: string;
  numberId?: string;
  kind: string;
  quantity: number;
  costCents: number | undefined;
  occurredAt?: string | undefined;
}

export interface Nachbuchung {
  occurredAt: string;
  ereignisVorhanden: boolean;
}

interface Nummer {
  id: string;
  tenantId: string;
  monthlyCostCents?: number;
}

interface Speicher {
  recordUsageEvent: (ereignis: Verbrauchsereignis) => unknown;
  recordUsageEventBestaetigt?: ((ereignis: Verbrauchsereignis) => Promise<void>) | null | undefined;
  addVoiceUsageCostCents: (tenantId: string, costCents: number) => { spendMonthKey: string; budgetPeriodKey: string };
  bucheAnrufKosten?: ((eingabe: { callId: string; tenantId: string; costCents: number }) => Promise<boolean>) | null | undefined;
  recordCallEstimatedCostCents: (
    callId: string,
    beleg: { costCents: number; chargeAnchors: { spendMonthKey: string; periodKey: string } },
  ) => Promise<unknown>;
}

export function voiceMinutesOf(call: Minutenanruf): number {
  if (!call.answeredAt || !call.endedAt) return 0;
  const minutes = Math.ceil((new Date(call.endedAt).getTime() - new Date(call.answeredAt).getTime()) / MS_PER_MINUTE);
  return Number.isFinite(minutes) ? minutes : 0;
}

export function callTariffCentsPerMin(call: Tarifanruf): number {
  if (billsCalibratedInboundRate(call)) return defaultConfig.billing.voiceTariffInboundCents;
  return tariffCentsPerMin(call.to, call.from);
}

function billsCalibratedInboundRate(call: Tarifanruf): boolean {
  return call.direction === "inbound" && call.costProfile !== KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
}

function liveVoiceMinutesOf(call: Tarifanruf, nowMs: number): number {
  const elapsedMs = carrierEndMsOf(call, nowMs) - callStartAnchorMs(call);
  if (!Number.isFinite(elapsedMs)) return NaN;
  return Math.max(0, Math.ceil(elapsedMs / MS_PER_MINUTE));
}

export function liveVoiceSpendCents(activeCalls: Tarifanruf[], nowMs: number): number {
  return activeCalls.reduce(
    (sum, call) => sum + liveVoiceMinutesOf(call, nowMs) * callTariffCentsPerMin(call),
    0,
  );
}

interface Messung {
  voiceMinutesOf: typeof voiceMinutesOf;
  recordVoiceMinuteMeter: (call: Anruf, occurredAt?: string) => unknown;
  reconcileVoiceBudget: (call: Anruf) => Promise<void>;
  recordNumberMonthMeter: (number: Nummer | null | undefined, nowIso: string) => boolean;
  recordDueNumberMonthMeters: (
    s: Parameters<typeof numbersDueForMonthMeter>[0],
    auswahl: { nowIso: string; tenantId?: string | null },
  ) => { faellig: number; gebucht: number; ohnePreis: number; fehler: number };
}

export function makeMetering({ store }: { store: Speicher }): Messung {
  function recordVoiceMinuteMeter(call: Anruf, occurredAt?: string): unknown {
    const minutes = voiceMinutesOf(call);
    if (minutes <= 0) return null;
    const ereignis = {
      id: `ue_voice_${call.id}`,
      tenantId: call.tenantId,
      callId: call.id,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: minutes,
      costCents: minutes * callTariffCentsPerMin(call),
      occurredAt,
    };
    return store.recordUsageEventBestaetigt?.(ereignis) ?? store.recordUsageEvent(ereignis);
  }

  async function reconcileVoiceBudget(call: Anruf): Promise<void> {
    const minutes = voiceMinutesOf(call);
    if (minutes <= 0 || Number.isInteger(call.estimatedCostCents)) return;
    const estimatedCostCents = minutes * callTariffCentsPerMin(call);
    if (store.bucheAnrufKosten) {
      await store.bucheAnrufKosten({ callId: call.id, tenantId: call.tenantId, costCents: estimatedCostCents });
      return;
    }
    const usage = store.addVoiceUsageCostCents(call.tenantId, estimatedCostCents);
    await store.recordCallEstimatedCostCents(call.id, {
      costCents: estimatedCostCents,
      chargeAnchors: chargeAnchorsOfUsage(usage),
    });
  }

  function monthlyRentCents(number: Nummer): number | null | undefined {
    return Number.isInteger(number.monthlyCostCents) ? number.monthlyCostCents : null;
  }

  function recordNumberMonthMeter(number: Nummer | null | undefined, nowIso: string): boolean {
    if (!number) return false;
    const costCents = monthlyRentCents(number);
    if (costCents === null) return false;
    store.recordUsageEvent({
      tenantId: number.tenantId,
      numberId: number.id,
      kind: USAGE_EVENT_KIND.NUMBER_MONTH,
      quantity: 1,
      costCents,
      occurredAt: nowIso,
    });
    return true;
  }

  function recordDueNumberMonthMeters(
    s: Parameters<typeof numbersDueForMonthMeter>[0],
    { nowIso, tenantId = null }: { nowIso: string; tenantId?: string | null },
  ) {
    const faellige = numbersDueForMonthMeter(s, { nowIso, tenantId });
    let gebucht = 0;
    let ohnePreis = 0;
    let fehler = 0;
    for (const number of faellige) {
      try {
        if (recordNumberMonthMeter(number, nowIso)) gebucht++;
        else ohnePreis++;
      } catch (err) {
        fehler++;
        console.error(`[number-month] Beleg fehlgeschlagen number=${number.id}:`, fehlerText(err));
      }
    }
    return { faellig: faellige.length, gebucht, ohnePreis, fehler };
  }

  return {
    voiceMinutesOf,
    recordVoiceMinuteMeter,
    reconcileVoiceBudget,
    recordNumberMonthMeter,
    recordDueNumberMonthMeters,
  };
}
