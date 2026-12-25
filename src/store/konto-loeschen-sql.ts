import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";

interface Zeile {
  id: string;
  sub: string;
  suspended_at: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  idp_subject: string | null;
}

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

export interface KontoLoeschStand {
  suspendedAt: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  workosKennungen: string[];
}

const TABELLEN_OHNE_FREMDSCHLUESSEL = ["leitungsplatz", "konsult_platz", "anruf_frist", "mandant_arbeit"];

const BEDINGUNG = `t.id <> '${BOOTSTRAP_TENANT_ID}' AND t.abo_zustand = '${KUNDENZUSTAND.BEENDET}' AND t.suspended_at IS NOT NULL AND t.number_release_pending IS NOT TRUE`;
const FREIGEGEBEN = `NOT EXISTS (SELECT 1 FROM number n WHERE n.tenant_id = t.id AND n.status <> 'released')
  AND NOT EXISTS (SELECT 1 FROM provisioning_job j WHERE j.tenant_id = t.id AND j.status = 'queued')
  AND NOT EXISTS (SELECT 1 FROM leitung_auflegen a WHERE a.tenant_id = t.id)`;

const KANDIDATEN_SQL = `SELECT t.id, t.suspended_at FROM tenant t WHERE ${BEDINGUNG} ORDER BY t.id`;
const STAND_SQL = `SELECT t.suspended_at, t.stripe_customer_id, t.stripe_subscription_id, t.idp_subject FROM tenant t
  WHERE t.id = $1 AND ${BEDINGUNG} AND ${FREIGEGEBEN}`;
const SPERREN_SQL = `SELECT t.id FROM tenant t WHERE t.id = $1 AND ${BEDINGUNG} AND ${FREIGEGEBEN} AND t.suspended_at = $2 FOR UPDATE`;
const KONTEN_SQL = `SELECT sub FROM account WHERE tenant_id = $1 ORDER BY sub`;
const IDP_FREI_SQL = `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM account WHERE sub = $2 AND tenant_id <> $1)
  AND NOT EXISTS (SELECT 1 FROM tenant WHERE idp_subject = $2 AND id <> $1)`;

async function imMandanten<T>(client: Verbindung, tenantId: string, arbeit: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenantId]);
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK");
    throw fehler;
  }
}

export async function kontoLoeschKandidaten(client: Verbindung): Promise<{ id: string; suspendedAt: string }[]> {
  const { rows } = await client.query(KANDIDATEN_SQL);
  return rows.map((zeile) => ({ id: zeile.id, suspendedAt: zeile.suspended_at }));
}

export function kontoLoeschStand(client: Verbindung, tenantId: string): Promise<KontoLoeschStand | null> {
  return imMandanten(client, tenantId, async () => {
    const zeile = (await client.query(STAND_SQL, [tenantId])).rows[0];
    if (!zeile) return null;
    const kennungen = new Set((await client.query(KONTEN_SQL, [tenantId])).rows.map((konto) => konto.sub));
    const idp = zeile.idp_subject;
    if (idp && !kennungen.has(idp) && (await client.query(IDP_FREI_SQL, [tenantId, idp])).rows.length > 0) kennungen.add(idp);
    return {
      suspendedAt: zeile.suspended_at,
      stripeCustomerId: zeile.stripe_customer_id,
      stripeSubscriptionId: zeile.stripe_subscription_id,
      workosKennungen: [...kennungen],
    };
  });
}

export function kontoLoeschen(client: Verbindung, tenantId: string, suspendedAt: string): Promise<boolean> {
  return imMandanten(client, tenantId, async () => {
    if ((await client.query(SPERREN_SQL, [tenantId, suspendedAt])).rows.length === 0) return false;
    for (const tabelle of TABELLEN_OHNE_FREMDSCHLUESSEL) await client.query(`DELETE FROM ${tabelle} WHERE tenant_id = $1`, [tenantId]);
    await client.query(`DELETE FROM profile WHERE tenant_id = $1`, [tenantId]);
    await client.query(`DELETE FROM tenant WHERE id = $1`, [tenantId]);
    return true;
  });
}
