import { z } from "zod";
import type { Laeufer, Verbindung } from "../kundendaten/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.js";

const ANRUFE_SQL = `SELECT id, direction, status, started_at, summary FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;

const ANRUFE = z.array(
  z.object({ id: z.string(), direction: z.string(), status: z.string(), started_at: z.string(), summary: z.string().nullable() }),
);

type Kennung = string | null;

interface PortalStore {
  withTenant: <Ergebnis>(tenantId: Kennung, arbeit: (client: Verbindung) => Promise<Ergebnis>) => Promise<Ergebnis>;
  listCalls: (tenantId: Kennung) => Promise<z.infer<typeof ANRUFE>>;
}

export function makePortalStore(runner: Laeufer): PortalStore {
  async function withTenant<Ergebnis>(tenantId: Kennung, arbeit: (client: Verbindung) => Promise<Ergebnis>): Promise<Ergebnis> {
    if (!tenantId) throw new Error("withTenant: tenantId Pflicht (fail-closed)");
    return await runner.withClient((client) => imMandantenArbeit(client, { tenantId }, arbeit));
  }

  return {
    withTenant,
    listCalls: (tenantId) =>
      withTenant(tenantId, async (client) => {
        const { rows } = await client.query(ANRUFE_SQL, [tenantId]);
        return ANRUFE.parse(rows);
      }),
  };
}
