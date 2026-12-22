import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { numbersDueForMonthMeter } from "../store.js";
import { fehlerText } from "../utils/fehler-text.ts";
import { yearMonthKey } from "../utils/month.ts";
import { MS_PER_MINUTE } from "../utils/timer.ts";

interface Minutenanruf {
  answeredAt?: string | null | undefined;
  endedAt?: string | null | undefined;
}

type Anruf = Minutenanruf & { id: string; tenantId: string };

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
  gebuchteNummernmonate: (tenantId: string, monatsKey: string) => Promise<{ numberId: string; occurredAt: string }[]>;
  recordUsageEvent: (ereignis: Verbrauchsereignis) => unknown;
  recordUsageEventBestaetigt?: ((ereignis: Verbrauchsereignis) => Promise<void>) | null | undefined;
}

export function voiceMinutesOf(call: Minutenanruf): number {
  if (!call.answeredAt || !call.endedAt) return 0;
  const minutes = Math.ceil((new Date(call.endedAt).getTime() - new Date(call.answeredAt).getTime()) / MS_PER_MINUTE);
  return Number.isFinite(minutes) ? minutes : 0;
}

interface Messung {
  voiceMinutesOf: typeof voiceMinutesOf;
  recordVoiceMinuteMeter: (call: Anruf, occurredAt?: string) => unknown;
  recordNumberMonthMeter: (number: Nummer | null | undefined, nowIso: string, bestaetigungen: Bestaetigungen) => boolean;
  recordDueNumberMonthMeters: (auswahl: {
    nowIso: string;
    tenantId: string;
    unterSperre: <T>(arbeit: (s: Parameters<typeof numbersDueForMonthMeter>[0]) => T) => Promise<T>;
  }) => Promise<Monatsbilanz & { abgelehnt: PromiseRejectedResult | undefined }>;
  nachzuholendeMandanten: () => string[];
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

  function nachholen(bestaetigungen: Bestaetigungen, tenantId: string): void {
    for (const beleg of unbestaetigt.values()) {
      if (beleg.tenantId === tenantId) schreiben(beleg, bestaetigungen);
    }
  }

  const offene = (tenantId: string): { numberId: string; occurredAt: string }[] =>
    [...unbestaetigt.values()].flatMap((beleg) =>
      beleg.tenantId === tenantId && beleg.numberId && beleg.occurredAt ? [{ numberId: beleg.numberId, occurredAt: beleg.occurredAt }] : [],
    );

  const mandanten = (): string[] => [...new Set([...unbestaetigt.values()].map((beleg) => beleg.tenantId))];

  return { schreiben, nachholen, offene, mandanten };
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
      costCents: 0,
      occurredAt: occurredAt ?? call.answeredAt ?? undefined,
    };
    return store.recordUsageEventBestaetigt?.(ereignis) ?? store.recordUsageEvent(ereignis);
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

  async function recordDueNumberMonthMeters({
    nowIso,
    tenantId,
    unterSperre,
  }: Parameters<Messung["recordDueNumberMonthMeters"]>[0]) {
    const monatsKey = Number.isNaN(Date.parse(nowIso)) ? null : yearMonthKey(new Date(nowIso));
    const belege = monatsKey === null ? [] : await store.gebuchteNummernmonate(tenantId, monatsKey);
    const bestaetigungen: Bestaetigungen = [];
    const bilanz = await unterSperre((s) => {
      const faellige = numbersDueForMonthMeter(s, { nowIso, tenantId, belege: [...belege, ...monatsbelege.offene(tenantId)] });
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
      return { faellig: faellige.length + nachzuholen, gebucht, ohnePreis, fehler };
    });
    return bestaetigteBilanz(bilanz, bestaetigungen);
  }

  return {
    voiceMinutesOf,
    recordVoiceMinuteMeter,
    recordNumberMonthMeter,
    recordDueNumberMonthMeters,
    nachzuholendeMandanten: monatsbelege.mandanten,
  };
}
