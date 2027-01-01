import { z } from "zod";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";

export { makeLoginBremse } from "./login-bremse.js";

const ANRUFE_SQL = `SELECT id, direction, status, started_at, summary FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;

const ANRUFE = z.array(
  z.object({ id: z.string(), direction: z.string(), status: z.string(), started_at: z.string(), summary: z.string().nullable() }),
);

export function makePortalStore(runner) {
  async function withTenant(tenantId, arbeit) {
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
