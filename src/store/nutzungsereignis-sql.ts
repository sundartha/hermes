import { fehlerText } from "../utils/fehler-text.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { lastDayOfMonth, monthStart } from "../utils/month.ts";
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const TAGE_NACH_MONATSENDE = 2;
const FEHLER = "[pg] nutzungsereignisse fehlgeschlagen:";
const NICHT_GESPEICHERT = "Nutzungsereignis nicht gespeichert";
const VERLOREN = "[billing] ki-token-ereignis verloren:";
export const MENGE_SQL = (teiler: string): string => `CASE
    WHEN answered_at IS NOT NULL AND ended_at IS NOT NULL
      AND answered_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' AND ended_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      AND pg_input_is_valid(answered_at, 'timestamptz') AND pg_input_is_valid(ended_at, 'timestamptz')
    THEN CEIL(EXTRACT(EPOCH FROM (date_trunc('milliseconds', ended_at::timestamptz) - date_trunc('milliseconds', answered_at::timestamptz))) / ${teiler}::numeric)
    ELSE 0 END`;
const MINUTEN_SQL = `SELECT (SELECT COALESCE(SUM(quantity), 0) FROM usage_event
  WHERE tenant_id = $1 AND kind = $2 AND occurred_at COLLATE "C" >= $3)
  + (SELECT COALESCE(SUM(offen.menge), 0) FROM (SELECT ${MENGE_SQL("$4")} AS menge FROM call
    WHERE tenant_id = $1 AND status <> 'active' AND answered_at IS NOT NULL AND answered_at COLLATE "C" >= $3
      AND billed_at IS NULL AND NOT EXISTS (SELECT 1 FROM usage_event WHERE usage_event.id = 'ue_voice_' || call.id)) AS offen) AS summe`;
const MONATSBELEGE_SQL = `SELECT number_id, occurred_at FROM usage_event
  WHERE tenant_id = $1 AND kind = $2 AND number_id IS NOT NULL
    AND occurred_at COLLATE "C" >= $3 AND occurred_at COLLATE "C" < $4 ORDER BY id ASC`;
const SCHREIBEN_SQL = `INSERT INTO usage_event
  (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT (id) DO UPDATE SET stripe_meter_sent = usage_event.stripe_meter_sent OR EXCLUDED.stripe_meter_sent`;

export interface GebuchterMonat {
  numberId: string;
  occurredAt: string;
}

export interface Nutzungsereignis {
  id: string;
  tenantId: string;
  callId: string | null;
  numberId?: string | null;
  kind: string;
  quantity: number;
  costCents: number;
  costMicroCents?: number | null;
  occurredAt: string;
  stripeMeterSent: boolean;
}

interface Zeile {
  id: string;
  tenant_id: string;
  call_id: string | null;
  number_id: string | null;
  kind: string;
  quantity: string | number;
  cost_cents: string | number;
  cost_micro_cents: string | number | null;
  occurred_at: string;
  stripe_meter_sent: boolean;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface NutzungsereignisSql {
  schreiben: (ereignisse: Nutzungsereignis[]) => Promise<unknown>;
  abwarten: () => Promise<void>;
  schreibenPflicht: (ereignis: Nutzungsereignis) => Promise<void>;
  schreibenEinmal: (ereignis: Nutzungsereignis) => Promise<boolean>;
  gebuchteMinuten: (tenantId: string, abIso: string) => Promise<number>;
  gebuchteNummernmonate: (tenantId: string, monatsKey: string) => Promise<GebuchterMonat[]>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

function werte(ereignis: Nutzungsereignis): unknown[] {
  return [
    ereignis.id,
    ereignis.tenantId,
    ereignis.callId,
    ereignis.numberId ?? null,
    ereignis.kind,
    ereignis.quantity,
    ereignis.costCents,
    ereignis.costMicroCents ?? null,
    ereignis.occurredAt,
    ereignis.stripeMeterSent,
  ];
}

export function macheNutzungsereignisSql({ runner, protokoll = console }: Abhaengigkeiten): NutzungsereignisSql {
  const fehlerMelden = (grund: string): void => {
    protokoll.error(FEHLER, grund);
  };

  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>, melden: (grund: string) => void = fehlerMelden): Promise<T | null> {
    try {
      return await runner.withClient((client) => inTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      melden(fehlerText(fehler));
      return null;
    }
  }

  async function jetztSchreiben(ereignisse: Nutzungsereignis[]): Promise<Set<string>> {
    const gescheitert = new Set<string>();
    const jeMandant = Map.groupBy(ereignisse, (ereignis) => ereignis.tenantId);
    await Promise.all(
      [...jeMandant].map(async ([tenantId, gruppe]) => {
        const geschrieben = await ausfuehren(tenantId, async (client) => {
          for (const ereignis of gruppe) await client.query(SCHREIBEN_SQL, werte(ereignis));
          return true;
        });
        if (geschrieben === null) gescheitert.add(tenantId);
      }),
    );
    return gescheitert;
  }

  const offen = new Set<Promise<unknown>>();

  return {
    abwarten: async () => {
      while (offen.size > 0) await Promise.allSettled([...offen]);
    },
    gebuchteMinuten: async (tenantId, abIso) => {
      const ergebnis = await runner.withClient((client) =>
        inTransaktion(client, tenantId, (verbunden) =>
          verbunden.query(MINUTEN_SQL, [tenantId, USAGE_EVENT_KIND.VOICE_MINUTE, abIso, MS_PER_MINUTE / MS_PER_SECOND]),
        ),
      );
      return Number(Reflect.get(Object(ergebnis.rows[0]), "summe"));
    },
    gebuchteNummernmonate: async (tenantId, monatsKey) => {
      const imMonat = new Date(`${monatsKey}-01T00:00:00.000Z`);
      const fenster = [
        new Date(monthStart(imMonat).getTime() - MS_PER_DAY).toISOString(),
        new Date(lastDayOfMonth(imMonat).getTime() + TAGE_NACH_MONATSENDE * MS_PER_DAY).toISOString(),
      ];
      const ergebnis = await runner.withClient((client) =>
        inTransaktion(client, tenantId, (verbunden) =>
          verbunden.query(MONATSBELEGE_SQL, [tenantId, USAGE_EVENT_KIND.NUMBER_MONTH, ...fenster]),
        ),
      );
      return ergebnis.rows.map((zeile) => ({ numberId: String(Reflect.get(Object(zeile), "number_id")), occurredAt: String(Reflect.get(Object(zeile), "occurred_at")) }));
    },
    schreiben: (ereignisse) => {
      const lauf = jetztSchreiben(ereignisse);
      offen.add(lauf);
      const weg = (): void => {
        offen.delete(lauf);
      };
      lauf.then(weg, weg);
      return lauf;
    },
    schreibenPflicht: async (ereignis) => {
      if ((await jetztSchreiben([ereignis])).has(ereignis.tenantId)) throw new Error(NICHT_GESPEICHERT);
    },
    schreibenEinmal: async (ereignis) => {
      const { tenantId, callId, quantity, costCents } = ereignis;
      const verlustMelden = (grund: string): void => {
        protokoll.error(VERLOREN, `mandant=${tenantId} anruf=${String(callId)} menge=${String(quantity)} cost_cents=${String(costCents)}`, grund);
      };
      const geschrieben = await ausfuehren(tenantId, (client) => client.query(SCHREIBEN_SQL, werte(ereignis)), verlustMelden);
      return geschrieben !== null;
    },
  };
}
