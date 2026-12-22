import { createHash } from "node:crypto";

export const SCHLUESSEL_ARTEN = {
  streamToken: "stream_token",
  twilioSid: "twilio_sid",
  konversation: "el_konversation",
  nummerVon: "nummer_von",
  nummerAn: "nummer_an",
} as const;

export const SCHLUESSEL_SUCHEN_SQL =
  "SELECT call_id, tenant_id FROM anruf_schluessel WHERE art = $1 AND wert_hash = $2 ORDER BY tenant_id, call_id";

export function schluesselHash(wert: unknown): string {
  return createHash("sha256").update(String(wert)).digest("hex");
}
