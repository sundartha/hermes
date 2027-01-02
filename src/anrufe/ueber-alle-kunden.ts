import { z } from "zod";

import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { Laeufer } from "./fristen-sql.ts";
import type { AusfallAnruf } from "./outage-detection.ts";

const KUNDE_DER_LEITUNG_SQL = "SELECT leitung, tenant_id FROM leitung_auflegen WHERE leitung = $1";
const KUNDEN = z.array(z.object({ tenant_id: z.string() }));

const ANRUFE_IM_FENSTER_SQL = `SELECT tenant_id AS "tenantId", direction, ended_at AS "endedAt", answered_at AS "answeredAt",
    failure_reason AS "failureReason", cost_profile AS "costProfile", el_fallback_at AS "elFallbackAt",
    elevenlabs_conversation_id AS "elevenlabsConversationId"
  FROM call WHERE ended_at >= $1 COLLATE "C" AND ended_at <= $2 COLLATE "C"
  ORDER BY tenant_id, ended_at`;
const ANRUFE_IM_FENSTER = z.array(
  z.object({
    tenantId: z.string(),
    direction: z.string(),
    endedAt: z.string(),
    answeredAt: z.string().nullable(),
    failureReason: z.string().nullable(),
    costProfile: z.string().nullable(),
    elFallbackAt: z.union([z.string(), z.date()]).nullable(),
    elevenlabsConversationId: z.string().nullable(),
  }),
);

export interface Fenster {
  nowMs: number;
  windowMs: number;
}

export async function kundeDerLeitung(lesend: Laeufer, leitung: string): Promise<string | undefined> {
  const [zeile] = KUNDEN.parse(await liesUeberAlleKunden(lesend, KUNDE_DER_LEITUNG_SQL, { werte: [leitung] }));
  return zeile?.tenant_id;
}

export async function anrufeImFenster(lesend: Laeufer, { nowMs, windowMs }: Fenster): Promise<AusfallAnruf[]> {
  const grenzen = [nowMs - windowMs, nowMs + windowMs].map((ms) => new Date(ms).toISOString());
  return ANRUFE_IM_FENSTER.parse(await liesUeberAlleKunden(lesend, ANRUFE_IM_FENSTER_SQL, { werte: grenzen }));
}
