import { budgetLesen, inMandantTransaktion } from "./nutzung-pg.js";

const FEHLER = "[pg] tenant-budget fehlgeschlagen:";
const SCHREIBEN_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, hard_cap_cents = EXCLUDED.hard_cap_cents`;
const VORBELEGEN_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO NOTHING`;

export function macheTenantBudgetSql({ einreihen, protokoll = console }) {
  async function ausfuehren(tenantId, arbeit) {
    try {
      return await einreihen((client) => inMandantTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      protokoll.error(FEHLER, fehler.message);
      return null;
    }
  }

  return {
    schreiben: (tenantId, { budgetCents, hardCapCents }) =>
      ausfuehren(tenantId, (client) => client.query(SCHREIBEN_SQL, [tenantId, budgetCents, hardCapCents])),
    vorbelegen: (tenantId, { budgetCents, hardCapCents }) =>
      ausfuehren(tenantId, async (client) => {
        await client.query(VORBELEGEN_SQL, [tenantId, budgetCents, hardCapCents]);
        return budgetLesen(client, tenantId);
      }),
  };
}
