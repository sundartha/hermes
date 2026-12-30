import { KOSTEN_QUELLE, fehlerText, zaehleKostenFehlend } from "../utils/eingang.ts";

export function meldeFehlt(quelle: string, grund: string, callId: string): void {
  console.warn(`[anrufkosten] quelle=${quelle} grund=${grund} call=${callId}`);
  zaehleKostenFehlend(quelle);
}

export function meldeSpeicherfehler(err: unknown, callId: string): void {
  meldeFehlt(KOSTEN_QUELLE.speicher, fehlerText(err).replace(/\s+/g, "_"), callId);
}
