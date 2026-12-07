import { inMandantTransaktion, nutzungZeileSchreiben, nutzungZeileSperren } from "./nutzung-pg.js";
import { kostenCentsBuchen } from "./zustand/nutzung.js";
import { getCall } from "./zustand/grundlagen.js";

interface Beleg {
  id: string;
  estimatedCostCents?: number | null;
  estimatedCostSpendMonthKey?: string | null;
  estimatedCostPeriodKey?: string | null;
}


const ANRUF_BUCHEN_SQL = `UPDATE call SET estimated_cost_cents = $3, estimated_cost_spend_month_key = $4,
  estimated_cost_period_key = $5 WHERE tenant_id = $1 AND id = $2 AND estimated_cost_cents IS NULL
  RETURNING estimated_cost_cents, estimated_cost_spend_month_key, estimated_cost_period_key`;
const ANRUF_LESEN_SQL = `SELECT estimated_cost_cents, estimated_cost_spend_month_key, estimated_cost_period_key
  FROM call WHERE tenant_id = $1 AND id = $2`;
const NICHT_GEFUNDEN = "Anruf nicht in der Datenbank";

interface Zeile {
  estimated_cost_cents: number | null;
  estimated_cost_spend_month_key: string | null;
  estimated_cost_period_key: string | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  state: { calls: Beleg[] };
  auffrischen: (tenantId: string) => Promise<unknown>;
  jetzt: () => string;
}

export interface AnrufKosten {
  callId: string;
  tenantId: string;
  costCents: number;
}

async function buchen(client: Client, { callId, tenantId, costCents }: AnrufKosten, nowIso: string): Promise<{ zeile: Zeile | undefined; gebucht: boolean }> {
  const bucket = await nutzungZeileSperren(client, tenantId);
  if (!Number.isFinite(bucket.costCents))
    console.error(`[anruf-kosten] grund=usage_korrupt tenant=${tenantId} call=${callId} cents=${String(costCents)} nicht in cost_eur gebucht`);
  const zustand = { usage: { [tenantId]: bucket } };
  kostenCentsBuchen(zustand, { tenantId, costCents, nowIso, quelle: "bucheAnrufKosten" });
  const belegt = await client.query(ANRUF_BUCHEN_SQL, [tenantId, callId, costCents, bucket.spendMonthKey, bucket.budgetPeriodKey]);
  if (belegt.rows[0]) {
    await nutzungZeileSchreiben(client, tenantId, bucket);
    return { zeile: belegt.rows[0], gebucht: true };
  }
  const gelesen = await client.query(ANRUF_LESEN_SQL, [tenantId, callId]);
  if (!gelesen.rows[0]) throw new Error(NICHT_GEFUNDEN);
  return { zeile: gelesen.rows[0], gebucht: false };
}

export function macheAnrufKostenBuchen({ einreihen, state, auffrischen, jetzt }: Abhaengigkeiten) {
  return async (eingabe: AnrufKosten): Promise<boolean> => {
    const { zeile, gebucht } = await einreihen((client) =>
      inTransaktion(client, eingabe.tenantId, () => buchen(client, eingabe, jetzt())),
    );
    const call = getCall(state, eingabe.callId);
    if (call && zeile) {
      call.estimatedCostCents = zeile.estimated_cost_cents;
      call.estimatedCostSpendMonthKey = zeile.estimated_cost_spend_month_key;
      call.estimatedCostPeriodKey = zeile.estimated_cost_period_key;
    }
    if (gebucht) await auffrischen(eingabe.tenantId);
    return gebucht;
  };
}
