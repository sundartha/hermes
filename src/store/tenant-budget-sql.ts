import { fehlerText } from "../utils/fehler-text.ts";
import { budgetLesen, inMandantTransaktion } from "./nutzung-pg.js";

const FEHLER = "[pg] tenant-budget fehlgeschlagen:";
const SCHREIBEN_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = EXCLUDED.budget_cents, hard_cap_cents = EXCLUDED.hard_cap_cents`;
const VORBELEGEN_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id) DO NOTHING`;

export interface Decke {
  budgetCents: number;
  hardCapCents: number;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  protokoll?: { error: (...teile: unknown[]) => void };
}

export interface TenantBudgetSql {
  schreiben: (tenantId: string, decke: Decke) => Promise<unknown>;
  vorbelegen: (tenantId: string, decke: Decke) => Promise<Decke | null>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

export function macheTenantBudgetSql({ einreihen, protokoll = console }: Abhaengigkeiten): TenantBudgetSql {
  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>): Promise<T | null> {
    try {
      return await einreihen((client) => inTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      protokoll.error(FEHLER, fehlerText(fehler));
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
