import { z } from "zod";

import type { Verbindung } from "./typen.ts";

const ANRUFZEILEN = z.array(z.object({ id: z.string(), tenant_id: z.string(), instanz: z.string().nullable() }));

const SETZEN_HOECHSTDAUER_SQL =
  "UPDATE call SET max_duration_s = COALESCE($3::int, max_duration_s) WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING id, tenant_id, instanz";

export async function hoechstdauerAmAnruf(
  client: Verbindung,
  { tenantId, callId, maxDurationS }: { tenantId: string; callId: string; maxDurationS: number | null },
): Promise<z.infer<typeof ANRUFZEILEN>[number] | undefined> {
  return ANRUFZEILEN.parse((await client.query(SETZEN_HOECHSTDAUER_SQL, [tenantId, callId, maxDurationS])).rows)[0];
}
