import { z } from "zod";

import { ANRUF_AKTIV, type GespeicherterAnruf, USAGE_EVENT_KIND } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import type { OffenerAnruf } from "./sprachminute-nachbuchen.ts";

const OFFENE_SQL = `SELECT call.*, EXISTS (SELECT 1 FROM usage_event
    WHERE usage_event.tenant_id = call.tenant_id AND usage_event.call_id = call.id AND usage_event.kind = $2) AS ereignis_vorhanden
  FROM call WHERE status <> $3 AND ended_at >= $1 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL
  ORDER BY tenant_id, seq`;
const OFFENE = z.array(z.object({ ereignis_vorhanden: z.boolean() }).passthrough());

export async function offeneSprachminuten(lesend: Laeufer, seitIso: string): Promise<OffenerAnruf<GespeicherterAnruf>[]> {
  const { zeilenZuAnrufen } = await import("../anrufdaten/eingang.ts");
  const zeilen = OFFENE.parse(await liesUeberAlleKunden(lesend, OFFENE_SQL, { werte: [seitIso, USAGE_EVENT_KIND.VOICE_MINUTE, ANRUF_AKTIV] }));
  return zeilen.flatMap((zeile) =>
    zeilenZuAnrufen([zeile], [], []).map((call) => ({ call, ereignisVorhanden: zeile.ereignis_vorhanden })),
  );
}
