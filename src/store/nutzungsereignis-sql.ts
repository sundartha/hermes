import { fehlerText } from "../utils/fehler-text.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { lastDayOfMonth, monthStart } from "../utils/month.ts";
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const TAGE_NACH_MONATSENDE = 2;
const FEHLER = "[pg] nutzungsereignisse fehlgeschlagen:";
const NICHT_GESPEICHERT = "Nutzungsereignis nicht gespeichert";
const VERLOREN = "[billing] ki-token-ereignis verloren:";
const LESEN_SQL = `SELECT id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents,
  occurred_at, stripe_meter_sent FROM usage_event WHERE tenant_id = $1 ORDER BY id ASC`;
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
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  runner?: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface NutzungsereignisSql {
  schreiben: (ereignisse: Nutzungsereignis[]) => Promise<unknown>;
  schreibenPflicht: (ereignis: Nutzungsereignis) => Promise<void>;
  schreibenEinmal: (ereignis: Nutzungsereignis) => Promise<boolean>;
  nachladen: (tenantId: string, abIso?: string | null) => Promise<Nutzungsereignis[] | null>;
  gebuchteMinuten: (tenantId: string, abIso: string) => Promise<number>;
  gebuchteNummernmonate: (tenantId: string, monatsKey: string) => Promise<GebuchterMonat[]>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

export function zeileZuNutzungsereignis(zeile: Zeile): Nutzungsereignis {
  const mikro = zeile.cost_micro_cents ?? null;
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    callId: zeile.call_id,
    numberId: zeile.number_id ?? null,
    kind: zeile.kind,
    quantity: Number(zeile.quantity),
    costCents: Number(zeile.cost_cents),
    costMicroCents: mikro === null ? null : Number(mikro),
    occurredAt: zeile.occurred_at,
    stripeMeterSent: zeile.stripe_meter_sent,
  };
}

export function ereignisseUebernehmen(spiegel: Nutzungsereignis[], gelesen: Nutzungsereignis[]): void {
  const eigene = new Map(spiegel.map((ereignis) => [ereignis.id, ereignis]));
  for (const ereignis of gelesen) {
    const eigenes = eigene.get(ereignis.id);
    if (!eigenes) spiegel.push(ereignis);
    else if (ereignis.stripeMeterSent) eigenes.stripeMeterSent = true;
  }
}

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

export function macheNutzungsereignisSql({ einreihen, runner, protokoll = console }: Abhaengigkeiten): NutzungsereignisSql {
  const inTabelleGesendet = new Set<string>();

  const leser = (): NonNullable<Abhaengigkeiten["runner"]> => {
    if (!runner) throw new Error("Kein Laeufer zum Lesen");
    return runner;
  };

  const fehlerMelden = (grund: string): void => {
    protokoll.error(FEHLER, grund);
  };

  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>, { melden = fehlerMelden, direkt = false }: { melden?: (grund: string) => void; direkt?: boolean } = {}): Promise<T | null> {
    try {
      const lauf = (client: Client) => inTransaktion(client, tenantId, arbeit);
      return await (direkt && runner ? runner.withClient(lauf) : einreihen(lauf));
    } catch (fehler) {
      melden(fehlerText(fehler));
      return null;
    }
  }

  async function jetztSchreiben(ereignisse: Nutzungsereignis[], direkt = false): Promise<Set<string>> {
    const gescheitert = new Set<string>();
    const offene = ereignisse.filter((ereignis) => !(ereignis.stripeMeterSent && inTabelleGesendet.has(ereignis.id)));
    const jeMandant = Map.groupBy(offene, (ereignis) => ereignis.tenantId);
    await Promise.all(
      [...jeMandant].map(async ([tenantId, gruppe]) => {
        const zeilen = gruppe.map(werte);
        const geschrieben = await ausfuehren(tenantId, async (client) => {
          for (const zeile of zeilen) await client.query(SCHREIBEN_SQL, zeile);
          return true;
        }, { direkt });
        if (geschrieben === null) {
          gescheitert.add(tenantId);
          return;
        }
        for (const { id, stripeMeterSent } of gruppe) if (stripeMeterSent) inTabelleGesendet.add(id);
      }),
    );
    return gescheitert;
  }

  return {
    gebuchteMinuten: async (tenantId, abIso) => {
      const ergebnis = await leser().withClient((client) =>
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
      const ergebnis = await leser().withClient((client) =>
        inTransaktion(client, tenantId, (verbunden) =>
          verbunden.query(MONATSBELEGE_SQL, [tenantId, USAGE_EVENT_KIND.NUMBER_MONTH, ...fenster]),
        ),
      );
      return ergebnis.rows.map((zeile) => ({ numberId: String(Reflect.get(Object(zeile), "number_id")), occurredAt: String(Reflect.get(Object(zeile), "occurred_at")) }));
    },
    schreiben: (ereignisse) => jetztSchreiben(ereignisse),
    schreibenPflicht: async (ereignis) => {
      if ((await jetztSchreiben([ereignis], true)).has(ereignis.tenantId)) throw new Error(NICHT_GESPEICHERT);
    },
    schreibenEinmal: async (ereignis) => {
      const { tenantId, callId, quantity, costCents } = ereignis;
      const verlustMelden = (grund: string): void => {
        protokoll.error(VERLOREN, `mandant=${tenantId} anruf=${String(callId)} menge=${String(quantity)} cost_cents=${String(costCents)}`, grund);
      };
      const geschrieben = await ausfuehren(tenantId, (client) => client.query(SCHREIBEN_SQL, werte(ereignis)), { melden: verlustMelden, direkt: true });
      return geschrieben !== null;
    },
    nachladen: async (tenantId, abIso) => {
      const zeilen = await ausfuehren(tenantId, (client) =>
        abIso === undefined
          ? client.query(LESEN_SQL, [tenantId])
          : client.query(
              `SELECT * FROM (${LESEN_SQL}) AS periode WHERE occurred_at COLLATE "C" >= $2 ORDER BY id ASC`,
              [tenantId, abIso],
            ),
      );
      if (zeilen === null) return null;
      const gelesen = zeilen.rows.map(zeileZuNutzungsereignis);
      for (const ereignis of gelesen) if (ereignis.stripeMeterSent) inTabelleGesendet.add(ereignis.id);
      return gelesen;
    },
  };
}
