import { inMandantTransaktion } from "./nutzung-pg.js";

const WIEDERHOLBAR_STUNDEN = 23;

const FREIE_SQL = `SELECT id FROM usage_event WHERE tenant_id = $1 AND kind = $2 AND id = ANY($3)
  AND NOT stripe_meter_sent AND meter_schluessel IS NULL FOR UPDATE`;
const VORMERKEN_SQL = `UPDATE usage_event SET meter_schluessel = $3, meter_vorgemerkt_am = now()
  WHERE tenant_id = $1 AND id = ANY($2)`;
const BUENDEL_SQL = `SELECT meter_schluessel AS schluessel, sum(quantity) AS menge, array_agg(id) AS ids,
  bool_or(meter_vorgemerkt_am < now() - make_interval(hours => $3)) AS ungeklaert
  FROM usage_event WHERE tenant_id = $1 AND kind = $2 AND NOT stripe_meter_sent AND meter_schluessel IS NOT NULL
  GROUP BY meter_schluessel ORDER BY meter_schluessel`;
const LOESEN_SQL = `UPDATE usage_event SET meter_schluessel = NULL, meter_vorgemerkt_am = NULL
  WHERE tenant_id = $1 AND meter_schluessel = $2 AND NOT stripe_meter_sent`;
const GESENDET_SQL = `UPDATE usage_event SET stripe_meter_sent = true, meter_schluessel = $3
  WHERE tenant_id = $1 AND id = ANY($2)`;

export interface MeterBuendel {
  tenantId: string;
  kind: string;
  schluessel: string;
  quantity: number;
  eventIds: string[];
  neu: boolean;
  ungeklaert: boolean;
}

export interface MeterAuswahl {
  tenantId: string;
  kind: string;
  eventIds: string[];
}

interface Zeile {
  id: string;
  schluessel: string;
  menge: string | number;
  ids: string[];
  ungeklaert: boolean;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

async function neuVormerken(client: Client, auswahl: MeterAuswahl, schluesselFuer: (ids: string[]) => string): Promise<string> {
  const { tenantId, kind, eventIds } = auswahl;
  const frei = (await client.query(FREIE_SQL, [tenantId, kind, eventIds])).rows.map((zeile) => zeile.id);
  const schluessel = schluesselFuer(frei);
  await client.query(VORMERKEN_SQL, [tenantId, frei, schluessel]);
  return schluessel;
}

export interface MeterVormerkungSql {
  vormerken: (auswahl: MeterAuswahl, schluesselFuer: (ids: string[]) => string) => Promise<MeterBuendel[]>;
  loesen: (buendel: MeterBuendel) => Promise<unknown>;
  gesendet: (buendel: MeterBuendel) => Promise<unknown>;
}

export function macheMeterVormerkungSql({ einreihen }: Abhaengigkeiten): MeterVormerkungSql {
  const alsMandant = <T>(tenantId: string, arbeit: (client: Client) => Promise<T>): Promise<T> =>
    einreihen((client) => inTransaktion(client, tenantId, arbeit));

  return {
    vormerken: (auswahl, schluesselFuer) => {
      const { tenantId, kind } = auswahl;
      return alsMandant(tenantId, async (client) => {
        const neuerSchluessel = await neuVormerken(client, auswahl, schluesselFuer);
        const { rows } = await client.query(BUENDEL_SQL, [tenantId, kind, WIEDERHOLBAR_STUNDEN]);
        return rows.map(({ schluessel, menge, ids, ungeklaert }) => ({
          tenantId,
          kind,
          schluessel,
          quantity: Number(menge),
          eventIds: ids,
          neu: schluessel === neuerSchluessel,
          ungeklaert,
        }));
      });
    },
    loesen: ({ tenantId, schluessel }) => alsMandant(tenantId, (client) => client.query(LOESEN_SQL, [tenantId, schluessel])),
    gesendet: ({ tenantId, eventIds, schluessel }) =>
      alsMandant(tenantId, (client) => client.query(GESENDET_SQL, [tenantId, eventIds, schluessel])),
  };
}
