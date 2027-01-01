import { z } from "zod";

import { ANRUF_AKTIV, AUSWERTUNG, type GespeicherterAnruf, USAGE_EVENT_KIND } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { DATENBANKZAHL } from "../utils/eingang.ts";
import type { OffenerAnruf } from "./sprachminute-nachbuchen.ts";

const SPRACHMINUTEN_SQL = `SELECT call.*, EXISTS (SELECT 1 FROM usage_event
    WHERE usage_event.tenant_id = call.tenant_id AND usage_event.call_id = call.id AND usage_event.kind = $2) AS ereignis_vorhanden
  FROM call WHERE status <> $3 AND ended_at >= $1 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL
  ORDER BY tenant_id, seq`;
const SPRACHMINUTEN = z.array(z.object({ ereignis_vorhanden: z.boolean() }).passthrough());
const LOESCHUNGEN_SQL = `SELECT call.id, call.tenant_id, call.elevenlabs_conversation_id
  FROM call JOIN anruf_kosten ON anruf_kosten.call_id = call.id
  WHERE call.status <> $1 AND call.ended_at >= $2 COLLATE "C" AND call.ended_at <= $3 COLLATE "C"
    AND call.auswertung IS DISTINCT FROM '${AUSWERTUNG.OFFEN}'
    AND anruf_kosten.elevenlabs_loeschen_offen AND call.elevenlabs_conversation_id IS NOT NULL
  ORDER BY call.tenant_id, call.ended_at`;
const TELNYX_FEHLENDE_SQL = `SELECT call.id, call.tenant_id
  FROM call JOIN anruf_telnyx_stand ON anruf_telnyx_stand.call_id = call.id
  WHERE call.status <> $1 AND call.ended_at >= $2 COLLATE "C" AND call.ended_at <= $3 COLLATE "C"
    AND call.answered_at IS NOT NULL AND call.telnyx_kosten_fehlen_gemeldet_am IS NULL
    AND NOT anruf_telnyx_stand.vollstaendig
  ORDER BY call.tenant_id, call.ended_at`;
export const KI_FELDER = `id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens`;
const KI_OFFEN_SQL = `SELECT ${KI_FELDER}, grund, erfasst_am FROM anruf_ki_offen ORDER BY tenant_id, erfasst_am`;
export const KUNDENMAIL_OFFEN = "versendet_at IS NULL AND freigegeben_at IS NOT NULL AND entfallen_at IS NULL";
const NAECHSTE_KUNDENMAIL_SQL = `SELECT id::text, tenant_id FROM kundenmail
  WHERE ${KUNDENMAIL_OFFEN} AND zustellung_ab <= $1 ORDER BY zustellung_ab, kundenmail.id LIMIT 1`;

const KI_ZWECK = z.enum(["zusammenfassung", "uebersetzung", "briefing"]);
const KI_GRUND = z.enum(["speicher", "preis", "nutzung"]);
const LOESCHUNGEN = z.array(z.object({ id: z.string(), tenant_id: z.string(), elevenlabs_conversation_id: z.string() }));
const TELNYX_FEHLENDE = z.array(z.object({ id: z.string(), tenant_id: z.string() }));
const KI_OFFENE = z.array(
  z.object({
    id: z.string(),
    tenant_id: z.string(),
    call_id: z.string(),
    zweck: KI_ZWECK,
    modell: z.string(),
    eingabe_tokens: DATENBANKZAHL,
    cache_schreib_tokens: DATENBANKZAHL,
    cache_lese_tokens: DATENBANKZAHL,
    ausgabe_tokens: DATENBANKZAHL,
    grund: KI_GRUND,
    erfasst_am: z.date(),
  }),
);
const KUNDENMAILS = z.array(z.object({ id: z.string(), tenant_id: z.string() }));

export type BeendeterAnruf = Pick<GespeicherterAnruf, "id" | "tenantId">;

export type GespraechZuLoeschen = BeendeterAnruf & {
  elevenlabsConversationId: NonNullable<GespeicherterAnruf["elevenlabsConversationId"]>;
};

export interface Beendet {
  seitIso: string;
  bisIso: string;
}

export type KiZweck = z.infer<typeof KI_ZWECK>;
export type KiGrund = z.infer<typeof KI_GRUND>;

export interface KiAntwort {
  id: string;
  tenantId: string;
  callId: string;
  zweck: KiZweck;
  modell: string;
  eingabeTokens: number;
  cacheSchreibTokens: number;
  cacheLeseTokens: number;
  ausgabeTokens: number;
}

export interface OffeneKiAntwort extends KiAntwort {
  grund: KiGrund;
  erfasstAm: string;
}

const zuKiAntwort = (zeile: z.infer<typeof KI_OFFENE>[number]): OffeneKiAntwort => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  callId: zeile.call_id,
  zweck: zeile.zweck,
  modell: zeile.modell,
  eingabeTokens: zeile.eingabe_tokens,
  cacheSchreibTokens: zeile.cache_schreib_tokens,
  cacheLeseTokens: zeile.cache_lese_tokens,
  ausgabeTokens: zeile.ausgabe_tokens,
  grund: zeile.grund,
  erfasstAm: zeile.erfasst_am.toISOString(),
});

export async function offeneSprachminuten(lesend: Laeufer, seitIso: string): Promise<OffenerAnruf<GespeicherterAnruf>[]> {
  const { zeilenZuAnrufen } = await import("../anrufdaten/eingang.ts");
  const zeilen = SPRACHMINUTEN.parse(await liesUeberAlleKunden(lesend, SPRACHMINUTEN_SQL, { werte: [seitIso, USAGE_EVENT_KIND.VOICE_MINUTE, ANRUF_AKTIV] }));
  return zeilen.flatMap((zeile) =>
    zeilenZuAnrufen([zeile], [], []).map((call) => ({ call, ereignisVorhanden: zeile.ereignis_vorhanden })),
  );
}

export async function offeneGespraechsloeschungen(lesend: Laeufer, { seitIso, bisIso }: Beendet): Promise<GespraechZuLoeschen[]> {
  const zeilen = LOESCHUNGEN.parse(await liesUeberAlleKunden(lesend, LOESCHUNGEN_SQL, { werte: [ANRUF_AKTIV, seitIso, bisIso] }));
  return zeilen.map((zeile) => ({ id: zeile.id, tenantId: zeile.tenant_id, elevenlabsConversationId: zeile.elevenlabs_conversation_id }));
}

export async function telnyxKostenFehlende(lesend: Laeufer, { seitIso, bisIso }: Beendet): Promise<BeendeterAnruf[]> {
  const zeilen = TELNYX_FEHLENDE.parse(await liesUeberAlleKunden(lesend, TELNYX_FEHLENDE_SQL, { werte: [ANRUF_AKTIV, seitIso, bisIso] }));
  return zeilen.map(({ id, tenant_id: tenantId }) => ({ id, tenantId }));
}

export async function offeneKiAntworten(lesend: Laeufer): Promise<OffeneKiAntwort[]> {
  return KI_OFFENE.parse(await liesUeberAlleKunden(lesend, KI_OFFEN_SQL)).map(zuKiAntwort);
}

export async function naechsteKundenmail(lesend: Laeufer, jetzt: Date): Promise<{ id: string; tenantId: string } | undefined> {
  const zeilen = KUNDENMAILS.parse(await liesUeberAlleKunden(lesend, NAECHSTE_KUNDENMAIL_SQL, { werte: [jetzt] }));
  return zeilen.map(({ id, tenant_id: tenantId }) => ({ id, tenantId }))[0];
}
