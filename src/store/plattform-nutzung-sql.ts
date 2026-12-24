import { fehlerText } from "../utils/fehler-text.ts";
import { newId } from "./zustand/grundlagen.js";
import { jetztDatum } from "../utils/zeitquelle.ts";

const FEHLER = "[pg] plattform-nummern fehlgeschlagen:";
const SPALTEN = "id, e164, purpose, provider, tenant_id, provider_number_id, bound_at, released_at, note";
const LESEN_SQL = `SELECT ${SPALTEN} FROM platform_number_use WHERE released_at IS NULL ORDER BY bound_at, id`;
const ANLEGEN_SQL = `INSERT INTO platform_number_use (${SPALTEN}) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8) ON CONFLICT DO NOTHING`;
const ZWECK_SCHLIESSEN_SQL = `UPDATE platform_number_use SET released_at = $3 WHERE purpose = $1 AND released_at IS NULL AND e164 IS DISTINCT FROM $2`;
const EIGENE_SCHLIESSEN_SQL = `UPDATE platform_number_use SET released_at = $3 WHERE e164 = $1 AND tenant_id IS NOT DISTINCT FROM $2 AND released_at IS NULL RETURNING ${SPALTEN}`;
const WIEDER_OEFFNEN_SQL = `UPDATE platform_number_use SET released_at = NULL WHERE id = ANY($1::text[])`;

export interface Bindung {
  id: string;
  e164: string;
  purpose: string;
  provider: string;
  tenantId?: string | null;
  providerNumberId?: string | null;
  boundAt: string | null;
  releasedAt?: string | null | undefined;
  note?: string | null;
}

type Zeit = Date | string | null | undefined;
interface Zeile {
  id: string;
  e164: string;
  purpose: string;
  provider: string;
  tenant_id: string | null;
  provider_number_id: string | null;
  bound_at: Zeit;
  released_at: Zeit;
  note: string | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  schreiber?: Abhaengigkeiten["runner"];
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface Gewuenscht {
  purpose: string;
  e164: string | null;
  provider: string;
  tenantId?: string | null;
  note?: string | null;
}

export interface PlattformNutzungSql {
  lesen: () => Promise<Bindung[]>;
  abgleichen: (gewuenscht: Gewuenscht[]) => Promise<Bindung[]>;
  eigeneSchliessen: (nummer: { e164: string | null | undefined; tenantId: string }) => Promise<Bindung[]>;
  wiederOeffnen: (ids: string[]) => Promise<void>;
}

const alsIso = (zeit: Zeit): string | null => (zeit instanceof Date ? zeit.toISOString() : (zeit ?? null));

function zeileZuBindung(zeile: Zeile): Bindung {
  return {
    id: zeile.id,
    e164: zeile.e164,
    purpose: zeile.purpose,
    provider: zeile.provider,
    tenantId: zeile.tenant_id,
    providerNumberId: zeile.provider_number_id,
    boundAt: alsIso(zeile.bound_at),
    releasedAt: alsIso(zeile.released_at),
    note: zeile.note,
  };
}

async function inTransaktion<T>(client: Client, arbeit: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw fehler;
  }
}

export function machePlattformNutzungSql({ runner, schreiber = runner, protokoll = console }: Abhaengigkeiten): PlattformNutzungSql {
  async function ausfuehren<T>(arbeit: () => Promise<T>): Promise<T> {
    try {
      return await arbeit();
    } catch (fehler) {
      protokoll.error(FEHLER, fehlerText(fehler));
      throw fehler;
    }
  }
  const offene = async (client: Client) => (await client.query(LESEN_SQL)).rows.map(zeileZuBindung);

  return {
    lesen: () => ausfuehren(() => runner.withClient(offene)),
    abgleichen: (gewuenscht) =>
      ausfuehren(() =>
        schreiber.withClient((client) =>
          inTransaktion(client, async () => {
            const jetzt = jetztDatum().toISOString();
            for (const { purpose, e164, provider, tenantId = null, note = null } of gewuenscht) {
              await client.query(ZWECK_SCHLIESSEN_SQL, [purpose, e164 ?? null, jetzt]);
              if (e164)
                await client.query(ANLEGEN_SQL, [newId("pnu"), e164, purpose, provider, tenantId, null, jetzt, note]);
            }
            return offene(client);
          }),
        ),
      ),
    eigeneSchliessen: ({ e164, tenantId }) =>
      e164
        ? ausfuehren(() =>
            schreiber.withClient(async (client) =>
              (await client.query(EIGENE_SCHLIESSEN_SQL, [e164, tenantId, jetztDatum().toISOString()])).rows.map(zeileZuBindung),
            ),
          )
        : Promise.resolve([]),
    wiederOeffnen: (ids) =>
      ids.length
        ? ausfuehren(() => schreiber.withClient(async (client) => {
            await client.query(WIEDER_OEFFNEN_SQL, [ids]);
          }))
        : Promise.resolve(),
  };
}
