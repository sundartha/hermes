import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { Verbindung } from "./typen.ts";

const TELNYX_FEHLT_VERMERKEN_SQL = `UPDATE call SET telnyx_kosten_fehlen_gemeldet_am = now()
  WHERE id = $1 AND tenant_id = $2 AND telnyx_kosten_fehlen_gemeldet_am IS NULL RETURNING id`;
const ELEVENLABS_FEHLT_VERMERKEN_SQL = `UPDATE call SET elevenlabs_kosten_fehlen_gemeldet_am = now()
  WHERE id = $1 AND tenant_id = $2 AND elevenlabs_kosten_fehlen_gemeldet_am IS NULL
    AND answered_at IS NOT NULL AND elevenlabs_conversation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE anruf_kosten.call_id = call.id) RETURNING id`;

interface Kennung {
  tenantId: GespeicherterAnruf["tenantId"];
  callId: GespeicherterAnruf["id"];
}

const vermerkeEinmal =
  (abfrage: string) =>
  async (client: Verbindung, { tenantId, callId }: Kennung): Promise<boolean> =>
    (await client.query(abfrage, [callId, tenantId])).rows.length > 0;

export const telnyxKostenFehlenVermerken = vermerkeEinmal(TELNYX_FEHLT_VERMERKEN_SQL);
export const elevenlabsKostenFehlenVermerken = vermerkeEinmal(ELEVENLABS_FEHLT_VERMERKEN_SQL);
