import { createHash } from "node:crypto";

export const SCHLUESSEL_NACH_ANBIETERKENNUNG_SQL =
  "SELECT call_id, tenant_id FROM anruf_schluessel WHERE art = 'twilio_sid' AND wert_hash = $1 ORDER BY tenant_id, call_id";

export function schluesselHash(wert: unknown): string {
  return createHash("sha256").update(String(wert)).digest("hex");
}
