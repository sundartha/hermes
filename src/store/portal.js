import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";

export { makeLoginBremse } from "./login-bremse.js";

export function makePortalStore(runner) {
  async function withTenant(tenantId, fn) {
    if (!tenantId) throw new Error("withTenant: tenantId Pflicht (fail-closed)");
    return runner.withClient((client, verwerfen) => imMandantenArbeit(client, { tenantId, verwerfen }, fn));
  }

  return {
    withTenant,
    listCalls: (tenantId) =>
      withTenant(
        tenantId,
        async (c) =>
          (
            await c.query(
              `SELECT id, direction, status, started_at, summary FROM call WHERE tenant_id = $1 ORDER BY seq DESC`,
              [tenantId],
            )
          ).rows,
      ),
  };
}
