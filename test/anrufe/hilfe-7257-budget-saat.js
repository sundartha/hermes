import { starteHermesAufPglite } from "../pg-helpers.js";

const BUDGET_SAAT_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, hard_cap_cents = EXCLUDED.hard_cap_cents
  RETURNING tenant_id`;

async function saeeBudgets(srv, tenantBudgets) {
  for (const { tenantId, budgetCents, hardCapCents } of tenantBudgets) {
    const { rows } = await srv.sql(BUDGET_SAAT_SQL, [tenantId, budgetCents, hardCapCents]);
    if (rows.length !== 1) throw new Error(`Kostendecke fuer ${tenantId} nicht in tenant_budget gesät`);
  }
}

export async function starteHermesAufPgliteMitBudgets({ seed, ...optionen }) {
  const { tenantBudgets = [], ...bestand } = seed;
  const gesaet = await starteHermesAufPglite({ ...optionen, seed: bestand });
  try {
    await saeeBudgets(gesaet, tenantBudgets);
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
  return gesaet.neustart();
}
