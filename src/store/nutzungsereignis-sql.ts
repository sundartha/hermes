import { fehlerText } from "../utils/fehler-text.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const FEHLER = "[pg] nutzungsereignisse fehlgeschlagen:";
const NICHT_GESPEICHERT = "Nutzungsereignis nicht gespeichert";
const VERLOREN = "[billing] ki-token-ereignis verloren:";
const LESEN_SQL = `SELECT id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents,
  occurred_at, stripe_meter_sent FROM usage_event WHERE tenant_id = $1 ORDER BY id ASC`;
const MINUTEN_SQL = `SELECT COALESCE(SUM(quantity), 0) AS summe FROM usage_event
  WHERE tenant_id = $1 AND kind = $2 AND occurred_at COLLATE "C" >= $3`;
const MINUTEN_MIT_SPIEGEL_SQL = `SELECT (SELECT COALESCE(SUM(quantity), 0) FROM usage_event
  WHERE tenant_id = $1 AND kind = $2 AND occurred_at COLLATE "C" >= $3) + COALESCE((SELECT SUM(m.menge) FROM unnest($4::text[], $5::float8[]) AS m(id, menge)
  WHERE NOT EXISTS (SELECT 1 FROM usage_event u WHERE u.id = m.id)), 0) AS summe`;
const SCHREIBEN_SQL = `INSERT INTO usage_event
  (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT (id) DO UPDATE SET stripe_meter_sent = usage_event.stripe_meter_sent OR EXCLUDED.stripe_meter_sent`;

export interface AngenommeneMinute {
  id: string;
  quantity: number;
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
  gebuchteMinuten: (tenantId: string, abIso: string, angenommen?: readonly AngenommeneMinute[]) => Promise<number>;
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
    gebuchteMinuten: async (tenantId, abIso, angenommen = []) => {
      if (!runner) throw new Error("Kein Laeufer fuer gebuchteMinuten");
      const grundwerte = [tenantId, USAGE_EVENT_KIND.VOICE_MINUTE, abIso];
      const ergebnis = await runner.withClient((client) =>
        inTransaktion(client, tenantId, (verbunden) =>
          angenommen.length === 0
            ? verbunden.query(MINUTEN_SQL, grundwerte)
            : verbunden.query(MINUTEN_MIT_SPIEGEL_SQL, [...grundwerte, angenommen.map(({ id }) => id), angenommen.map(({ quantity }) => quantity)]),
        ),
      );
      return Number(Reflect.get(Object(ergebnis.rows[0]), "summe"));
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
