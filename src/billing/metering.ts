import { type GespeicherteNummer, type GespeicherterAnruf, USAGE_EVENT_KIND } from "../begriffe/eingang.ts";
import { fehlerText, yearMonthKey, MS_PER_MINUTE } from "../utils/eingang.ts";
import { monatsschluesselVon, numbersDueForMonthMeter, type GebuchterMonat } from "./nummernmonat.ts";

type Minutenanruf = Pick<GespeicherterAnruf, "answeredAt" | "endedAt" | "minutenfaktor">;

type Anruf = Minutenanruf & Pick<GespeicherterAnruf, "id" | "tenantId">;

interface Verbrauchsereignis {
  id?: string;
  tenantId: string;
  callId?: string;
  numberId?: string;
  kind: string;
  quantity: number;
  costCents: number;
  occurredAt?: string | undefined;
}

export interface Nachbuchung {
  occurredAt: string | null;
  ereignisVorhanden: boolean;
}

type Nummer = Pick<GespeicherteNummer, "id" | "tenantId" | "monthlyCostCents">;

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
  gebuchteNummernmonate: (tenantId: string, monatsKey: string) => Promise<GebuchterMonat[]>;
  recordUsageEventBestaetigt: (ereignis: Verbrauchsereignis) => Promise<void>;
}

export function gesprocheneMinuten({ answeredAt, endedAt }: Pick<Minutenanruf, "answeredAt" | "endedAt">): number {
  if (!answeredAt || !endedAt) return 0;
  const minuten = Math.ceil((new Date(endedAt).getTime() - new Date(answeredAt).getTime()) / MS_PER_MINUTE);
  return Number.isFinite(minuten) ? Math.max(0, minuten) : 0;
}

export function voiceMinutesOf(call: Minutenanruf): number {
  return gesprocheneMinuten(call) * call.minutenfaktor;
}

interface Messung {
  voiceMinutesOf: typeof voiceMinutesOf;
  recordVoiceMinuteMeter: (call: Anruf, occurredAt?: string | null) => unknown;
  recordNumberMonthMeter: (number: Nummer | null | undefined, nowIso: string, bestaetigungen: Bestaetigungen) => boolean;
  recordDueNumberMonthMeters: (auswahl: {
    nowIso: string;
    tenantId: string;
    bild: Parameters<typeof numbersDueForMonthMeter>[0];
  }) => Promise<Monatsbilanz & { abgelehnt: PromiseRejectedResult | undefined }>;
  nachzuholendeMandanten: () => string[];
}

type Bestaetigungen = Promise<void>[];

function makeMonatsbelege(store: Speicher) {
  const unbestaetigt = new Map<string, Monatsbeleg>();

  function schreiben(beleg: Monatsbeleg, bestaetigungen: Bestaetigungen): void {
    bestaetigungen.push(
      store.recordUsageEventBestaetigt(beleg).then(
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

  const offene = (tenantId: string): GebuchterMonat[] =>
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
  function recordVoiceMinuteMeter(call: Anruf, occurredAt?: string | null): unknown {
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
    return store.recordUsageEventBestaetigt(ereignis);
  }

  function monthlyRentCents(number: Nummer): number | null {
    const { monthlyCostCents } = number;
    return typeof monthlyCostCents === "number" && Number.isInteger(monthlyCostCents) ? monthlyCostCents : null;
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
    bild,
  }: Parameters<Messung["recordDueNumberMonthMeters"]>[0]) {
    const monatsKey = monatsschluesselVon(nowIso);
    const belege = monatsKey === null ? [] : await store.gebuchteNummernmonate(tenantId, monatsKey);
    const bestaetigungen: Bestaetigungen = [];
    const faellige = numbersDueForMonthMeter(bild, { nowIso, tenantId, belege: [...belege, ...monatsbelege.offene(tenantId)] });
    monatsbelege.nachholen(bestaetigungen, tenantId);
    const nachzuholen = bestaetigungen.length;
    let ohnePreis = 0;
    let fehler = 0;
    for (const number of faellige) {
      try {
        if (!recordNumberMonthMeter(number, nowIso, bestaetigungen)) ohnePreis++;
      } catch (err) {
        fehler++;
        console.error(`[number-month] Beleg fehlgeschlagen number=${number.id}:`, fehlerText(err));
      }
    }
    const bilanz = { faellig: faellige.length + nachzuholen, gebucht: 0, ohnePreis, fehler };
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
