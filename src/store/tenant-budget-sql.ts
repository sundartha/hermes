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
  schreibenPflicht: (tenantId: string, decke: Decke) => Promise<void>;
  vorbelegen: (tenantId: string, decke: Decke) => Promise<Decke | null>;
  zeileGilt: (tenantId: string, zeile: Decke) => boolean;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const inTransaktion: InTransaktion = inMandantTransaktion;

const zeileSchreiben = (client: Client, sql: string, [tenantId, decke]: [string, Decke]): Promise<unknown> =>
  inTransaktion(client, tenantId, () => client.query(sql, [tenantId, decke.budgetCents, decke.hardCapCents]));

export function macheTenantBudgetSql({ einreihen, protokoll = console }: Abhaengigkeiten): TenantBudgetSql {
  const offen = new Map<string, Decke>();

  function melden(fehler: unknown): void {
    protokoll.error(FEHLER, fehlerText(fehler));
  }

  function zeileGilt(tenantId: string, zeile: Decke): boolean {
    const ungeschrieben = offen.get(tenantId);
    if (ungeschrieben && zeile.hardCapCents > ungeschrieben.hardCapCents) return false;
    offen.delete(tenantId);
    return true;
  }

  function schreibenPflicht(tenantId: string, { budgetCents, hardCapCents }: Decke): Promise<void> {
    const decke = { budgetCents, hardCapCents };
    return einreihen((client) => zeileSchreiben(client, SCHREIBEN_SQL, [tenantId, decke])).then(
      () => {
        offen.delete(tenantId);
      },
      (fehler: unknown) => {
        offen.set(tenantId, decke);
        melden(fehler);
        throw fehler;
      },
    );
  }

  const schreiben = (tenantId: string, decke: Decke): Promise<unknown> =>
    Promise.allSettled([schreibenPflicht(tenantId, decke)]);

  async function ausfuehren<T>(tenantId: string, arbeit: (client: Client) => Promise<T>): Promise<T> {
    try {
      return await einreihen((client) => inTransaktion(client, tenantId, arbeit));
    } catch (fehler) {
      melden(fehler);
      throw fehler;
    }
  }

  return {
    schreiben,
    schreibenPflicht,
    zeileGilt,
    vorbelegen: (tenantId, { budgetCents, hardCapCents }) =>
      ausfuehren(tenantId, async (client) => {
        await client.query(VORBELEGEN_SQL, [tenantId, budgetCents, hardCapCents]);
        return budgetLesen(client, tenantId);
      }),
  };
}
