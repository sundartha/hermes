import { z } from "zod";

import type { Verbindung } from "./typen.ts";

const BEGONNENE = z.array(z.object({ started_at: z.string() }));

const INHALT_STEHT_SQL = `UPDATE call SET el_bound_at = COALESCE(el_bound_at, $3) WHERE tenant_id = $1 AND id = $2 AND status = 'active'`;
const LEITUNG_AM_ANRUF_SQL = `UPDATE call SET call_control_id = $3 WHERE tenant_id = $1 AND id = $2 AND call_control_id IS NULL
  RETURNING started_at`;

export async function inhaltStehtAmAnruf(
  client: Verbindung,
  { tenantId, callId, inhaltVonIso }: { tenantId: string; callId: string; inhaltVonIso: string },
): Promise<boolean> {
  const laufend = await client.query(INHALT_STEHT_SQL, [tenantId, callId, inhaltVonIso]);
  return laufend.rowCount === 1;
}

export async function leitungAmAnruf(
  client: Verbindung,
  { tenantId, callId, leitung }: { tenantId: string; callId: string; leitung: string },
): Promise<{ started_at: string } | undefined> {
  return BEGONNENE.parse((await client.query(LEITUNG_AM_ANRUF_SQL, [tenantId, callId, leitung])).rows)[0];
}
