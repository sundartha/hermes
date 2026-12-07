import { isBookableCents, USAGE_CORRUPT_REASON } from "../begriffe/abrechnung.ts";
import { emptyUsage } from "./leerzustaende.js";
import { RESERVIERUNG_GRUND } from "./budget-reserve.js";
import { budgetLesen, inMandantTransaktion, nutzungAusZeile } from "./nutzung-pg.js";
import { gateNutzungCents } from "./zustand/budget.js";

const SPERRE_NAMENSRAUM = 2666;
const SPERRE_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM budget_reservierung WHERE tenant_id = $1 AND ablauf_um <= now()`;
const NUTZUNG_SQL = `SELECT * FROM usage WHERE tenant_id = $1`;
const OFFEN_SQL = `SELECT coalesce(sum(cents), 0)::float8 AS cents FROM budget_reservierung WHERE tenant_id = $1`;
const ANLEGEN_SQL = `INSERT INTO budget_reservierung (call_id, tenant_id, cents, ablauf_um)
  VALUES ($1, $2, $3, now() + make_interval(secs => $4))`;
const FREIGEBEN_SQL = `DELETE FROM budget_reservierung WHERE call_id = $1 AND tenant_id = $2`;

export function makePostgresBudgetReserve(runner) {
  const inTransaktion = (tenantId, arbeit) =>
    runner.withClient((client) => inMandantTransaktion(client, tenantId, arbeit));

  async function verbrauchCents(client, { tenantId, cfg }) {
    const { rows } = await client.query(NUTZUNG_SQL, [tenantId]);
    const bucket = rows.length ? nutzungAusZeile(rows[0], tenantId) : emptyUsage();
    const gate = gateNutzungCents({ usage: { [tenantId]: bucket } }, { tenantId, cfg, nowIso: new Date().toISOString() });
    if (isBookableCents(gate) && isBookableCents(bucket.costCents)) return gate;
    console.error(`[budget-reservierung] grund=${USAGE_CORRUPT_REASON} tenant=${tenantId} Verbrauch unlesbar, abgelehnt`);
    return null;
  }

  async function reservieren({ callId, tenantId, cents, capCents, ablaufS, cfg }) {
    try {
      return await inTransaktion(tenantId, async (client) => {
        await client.query(SPERRE_SQL, [SPERRE_NAMENSRAUM, tenantId]);
        await client.query(ABGELAUFENE_LOESCHEN_SQL, [tenantId]);
        const verbraucht = await verbrauchCents(client, { tenantId, cfg });
        if (verbraucht === null) return { reserviert: false, grund: RESERVIERUNG_GRUND.DB };
        const { rows } = await client.query(OFFEN_SQL, [tenantId]);
        const budget = await budgetLesen(client, tenantId);
        const verbleibend = (budget?.hardCapCents ?? capCents) - verbraucht - rows[0].cents;
        if (cents > verbleibend)
          return { reserviert: false, grund: RESERVIERUNG_GRUND.DECKE, verbleibendCents: verbleibend };
        await client.query(ANLEGEN_SQL, [callId, tenantId, cents, ablaufS]);
        return { reserviert: true };
      });
    } catch (fehler) {
      console.error("[budget-reservierung] Datenbank nicht erreichbar, abgelehnt:", fehler.message);
      return { reserviert: false, grund: RESERVIERUNG_GRUND.DB };
    }
  }

  async function freigeben({ callId, tenantId }) {
    try {
      await inTransaktion(tenantId, (client) => client.query(FREIGEBEN_SQL, [callId, tenantId]));
    } catch (fehler) {
      console.error("[budget-reservierung] Reserve nicht freigegeben, bleibt bis zum Ablauf:", fehler.message);
    }
  }

  return { reservieren, freigeben };
}
