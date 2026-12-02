import { fehlerText } from "../utils/fehler-text.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

const FEHLER = "[pg] nutzungsereignisse fehlgeschlagen:";
const NICHT_GESPEICHERT = "Nutzungsereignis nicht gespeichert";
const VERLOREN = "[billing] ki-token-ereignis verloren:";
const LESEN_SQL = `SELECT id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents,
  occurred_at, stripe_meter_sent FROM usage_event WHERE tenant_id = $1 ORDER BY id ASC`;
const SCHREIBEN_SQL = `INSERT INTO usage_event
  (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT (id) DO UPDATE SET stripe_meter_sent = usage_event.stripe_meter_sent OR EXCLUDED.stripe_meter_sent`;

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
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface NutzungsereignisSql {
  schreiben: (ereignisse: Nutzungsereignis[]) => Promise<unknown>;
  schreibenPflicht: (ereignis: Nutzungsereignis) => Promise<void>;
  schreibenEinmal: (ereignis: Nutzungsereignis) => Promise<boolean>;
  nachladen: (tenantId: string, abIso?: string | null) => Promise<Nutzungsereignis[] | null>;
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

export function macheNutzungsereignisSql({ einreihen, protokoll = console }: Abhaengigkeiten): NutzungsereignisSql {
  const offen = new Map<string, Nutzungsereignis>();
  const bestaetigt = new Set<string>();

  const fehlerMelden = (grund: string): void => {
    protokoll.error(FEHLER, grund);
  };

  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>, melden = fehlerMelden): Promise<T | null> {
    try {
      return await einreihen((client) => inTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      melden(fehlerText(fehler));
      return null;
    }
  }

  async function offeneSchreiben(): Promise<Set<string>> {
    const gescheitert = new Set<string>();
    const jeMandant = Map.groupBy([...offen.values()], (ereignis) => ereignis.tenantId);
    await Promise.all(
      [...jeMandant].map(async ([tenantId, ereignisse]) => {
        const staende = ereignisse.map((ereignis) => ({ ...ereignis }));
        const geschrieben = await ausfuehren(tenantId, async (client) => {
          for (const stand of staende) await client.query(SCHREIBEN_SQL, werte(stand));
          return true;
        });
        if (!geschrieben) {
          gescheitert.add(tenantId);
          return;
        }
        for (const { id, stripeMeterSent } of staende) {
          if (offen.get(id)?.stripeMeterSent === stripeMeterSent) offen.delete(id);
          if (stripeMeterSent) bestaetigt.add(id);
        }
      }),
    );
    return gescheitert;
  }

  return {
    schreiben: (ereignisse) => {
      for (const ereignis of ereignisse) {
        if (!(ereignis.stripeMeterSent && bestaetigt.has(ereignis.id))) offen.set(ereignis.id, ereignis);
      }
      return offeneSchreiben();
    },
    schreibenPflicht: async (ereignis) => {
      offen.set(ereignis.id, ereignis);
      if ((await offeneSchreiben()).has(ereignis.tenantId)) throw new Error(NICHT_GESPEICHERT);
    },
    schreibenEinmal: async (ereignis) => {
      const { tenantId, callId, quantity, costCents } = ereignis;
      const verlustMelden = (grund: string): void => {
        protokoll.error(VERLOREN, `mandant=${tenantId} anruf=${String(callId)} menge=${String(quantity)} cost_cents=${String(costCents)}`, grund);
      };
      const geschrieben = await ausfuehren(tenantId, (client) => client.query(SCHREIBEN_SQL, werte(ereignis)), verlustMelden);
      return geschrieben !== null;
    },
    nachladen: async (tenantId, abIso) => {
      await offeneSchreiben();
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
      for (const ereignis of gelesen) if (ereignis.stripeMeterSent) bestaetigt.add(ereignis.id);
      return gelesen;
    },
  };
}
