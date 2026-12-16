import { MS_PER_SECOND } from "../utils/timer.ts";
import { KAUF_ANSPRUCH_MS } from "../begriffe/nummern-vergabe.ts";

const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const BEANSPRUCHEN_SQL = `
  UPDATE number SET kauf_lauf = $3, kauf_anspruch_bis = now() + make_interval(secs => $4)
  WHERE tenant_id = $1 AND id = $2 AND status IN ('requested', 'provisioning')
    AND (kauf_anspruch_bis IS NULL OR kauf_anspruch_bis < now())`;
const FREIGEBEN_SQL = `
  UPDATE number SET kauf_lauf = NULL, kauf_anspruch_bis = NULL
  WHERE tenant_id = $1 AND id = $2 AND kauf_lauf = $3`;
const ZEILE_SQL = `SELECT 1 FROM number WHERE tenant_id = $1 AND id = $2`;
const ROLLBACK_FEHLER = "[pg] nummernkauf-anspruch rollback fehlgeschlagen:";

export interface KaufAnspruchEingabe {
  tenantId: string;
  numberId: string;
  lauf: string;
}

export interface KaufAnspruch {
  beanspruchen: (eingabe: KaufAnspruchEingabe) => Promise<boolean>;
  freigeben: (eingabe: KaufAnspruchEingabe) => Promise<void>;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rowCount: number | null }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

function meldeRollback(fehler: Error): void {
  console.error(ROLLBACK_FEHLER, fehler.message);
}

async function inTransaktion<T>(runner: Runner, tenantId: string, arbeit: (client: Client) => Promise<T>): Promise<T> {
  return runner.withClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(MANDANT_SQL, [tenantId]);
      const ergebnis = await arbeit(client);
      await client.query("COMMIT");
      return ergebnis;
    } catch (fehler) {
      await client.query("ROLLBACK").catch(meldeRollback);
      throw fehler;
    }
  });
}

export function macheNummernkaufAnspruch(runner: Runner): KaufAnspruch {
  return {
    beanspruchen: ({ tenantId, numberId, lauf }) =>
      inTransaktion(runner, tenantId, async (client) => {
        const { rowCount } = await client.query(BEANSPRUCHEN_SQL, [
          tenantId,
          numberId,
          lauf,
          KAUF_ANSPRUCH_MS / MS_PER_SECOND,
        ]);
        if (rowCount === 1) return true;
        return (await client.query(ZEILE_SQL, [tenantId, numberId])).rowCount === 0;
      }),
    freigeben: async ({ tenantId, numberId, lauf }) => {
      await inTransaktion(runner, tenantId, (client) => client.query(FREIGEBEN_SQL, [tenantId, numberId, lauf]));
    },
  };
}

const anspruchJeZustand = new WeakMap<object, KaufAnspruch>();

export function bindeKaufAnspruch(zustand: object, anspruch: KaufAnspruch): void {
  anspruchJeZustand.set(zustand, anspruch);
}

export function kaufAnspruchVon(zustand: object): KaufAnspruch | undefined {
  return anspruchJeZustand.get(zustand);
}
