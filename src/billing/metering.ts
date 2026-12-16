import { config as defaultConfig } from "../config.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { callStartAnchorMs, carrierEndMsOf } from "../begriffe/anrufdauer.ts";
import { chargeAnchorsOfUsage, numbersDueForMonthMeter } from "../store.js";
import { tariffCentsPerMin } from "../telephony/outbound-gates.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { yearMonthKey } from "../utils/month.ts";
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

interface Monatsbeleg extends Verbrauchsereignis {
  id: string;
}

interface Monatsbilanz {
  faellig: number;
  gebucht: number;
  ohnePreis: number;
  fehler: number;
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

function liveVoiceMinutesOf(call: Tarifanruf & Minutenanruf, nowMs: number): number {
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
  recordNumberMonthMeter: (number: Nummer | null | undefined, nowIso: string, bestaetigungen: Bestaetigungen) => boolean;
  recordDueNumberMonthMeters: (
    s: Parameters<typeof numbersDueForMonthMeter>[0],
    auswahl: { nowIso: string; tenantId?: string | null },
  ) => Monatsbilanz & { bestaetigt: Promise<Monatsbilanz & { abgelehnt: PromiseRejectedResult | undefined }> };
}

type Bestaetigungen = Promise<void>[];

function makeMonatsbelege(store: Speicher) {
  const unbestaetigt = new Map<string, Monatsbeleg>();

  function schreiben(beleg: Monatsbeleg, bestaetigungen: Bestaetigungen): void {
    const bestaetigtSchreiben = store.recordUsageEventBestaetigt;
    if (!bestaetigtSchreiben) {
      store.recordUsageEvent(beleg);
      return;
    }
    bestaetigungen.push(
      bestaetigtSchreiben(beleg).then(
        () => {
          unbestaetigt.delete(beleg.id);
        },
        (ablehnung: unknown) => {
          unbestaetigt.set(beleg.id, beleg);
          throw ablehnung;
        },
      ),
    );
  }

  function nachholen(bestaetigungen: Bestaetigungen, tenantId: string | null): void {
    for (const beleg of unbestaetigt.values()) {
      if (tenantId === null || beleg.tenantId === tenantId) schreiben(beleg, bestaetigungen);
    }
  }

  return { schreiben, nachholen };
}

async function bestaetigteBilanz(bilanz: Monatsbilanz, bestaetigungen: Bestaetigungen) {
  const ergebnisse = await Promise.allSettled(bestaetigungen);
  const ablehnungen = ergebnisse.filter((ergebnis) => ergebnis.status === "rejected");
  return {
    ...bilanz,
    gebucht: bilanz.gebucht + ergebnisse.length - ablehnungen.length,
    fehler: bilanz.fehler + ablehnungen.length,
    abgelehnt: ablehnungen[0],
  };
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
      occurredAt: occurredAt ?? call.answeredAt ?? undefined,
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

  const monatsbelege = makeMonatsbelege(store);

  function recordNumberMonthMeter(number: Nummer | null | undefined, nowIso: string, bestaetigungen: Bestaetigungen): boolean {
    if (!number) return false;
    const costCents = monthlyRentCents(number);
    if (costCents === null) return false;
    const beleg = {
      id: `ue_numbermonth_${number.id}_${yearMonthKey(new Date(nowIso))}`,
      tenantId: number.tenantId,
      numberId: number.id,
      kind: USAGE_EVENT_KIND.NUMBER_MONTH,
      quantity: 1,
      costCents,
      occurredAt: nowIso,
    };
    monatsbelege.schreiben(beleg, bestaetigungen);
    return true;
  }

  function recordDueNumberMonthMeters(
    s: Parameters<typeof numbersDueForMonthMeter>[0],
    { nowIso, tenantId = null }: { nowIso: string; tenantId?: string | null },
  ) {
    const faellige = numbersDueForMonthMeter(s, { nowIso, tenantId });
    const bestaetigungen: Bestaetigungen = [];
    monatsbelege.nachholen(bestaetigungen, tenantId);
    const nachzuholen = bestaetigungen.length;
    let gebucht = 0;
    let ohnePreis = 0;
    let fehler = 0;
    for (const number of faellige) {
      try {
        if (!recordNumberMonthMeter(number, nowIso, bestaetigungen)) ohnePreis++;
        else if (!store.recordUsageEventBestaetigt) gebucht++;
      } catch (err) {
        fehler++;
        console.error(`[number-month] Beleg fehlgeschlagen number=${number.id}:`, fehlerText(err));
      }
    }
    const bilanz = { faellig: faellige.length + nachzuholen, gebucht, ohnePreis, fehler };
    return { ...bilanz, bestaetigt: bestaetigteBilanz(bilanz, bestaetigungen) };
  }

  return {
    voiceMinutesOf,
    recordVoiceMinuteMeter,
    reconcileVoiceBudget,
    recordNumberMonthMeter,
    recordDueNumberMonthMeters,
  };
}
