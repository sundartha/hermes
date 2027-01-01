import { z } from "zod";

import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { liesUeberAlleKunden, liesUeberAlleKundenMitVerbindung, type Angaben, type Leser } from "../db/ueber-alle-kunden.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const NULLZEICHEN = "\u0000";
const NACH_SCHLUESSEL_SQL = {
  streamToken: "SELECT id, tenant_id FROM call WHERE stream_token = $1 ORDER BY tenant_id, id",
  konversation: "SELECT id, tenant_id FROM call WHERE elevenlabs_conversation_id = $1 ORDER BY tenant_id, id",
} as const;
const NACH_KENNUNG_SQL = "SELECT id, tenant_id FROM call WHERE id = $1 OR twilio_sid = $1 ORDER BY (id = $1) DESC, tenant_id, id LIMIT 1";
const VERGEBENE_KONVERSATIONEN_SQL =
  "SELECT DISTINCT elevenlabs_conversation_id AS kennung FROM call WHERE elevenlabs_conversation_id = ANY($1::text[]) AND id <> $2";
const NUMMER_IM_ANRUF_SQL = `SELECT id, tenant_id FROM call WHERE status = '${ANRUF_AKTIV}' AND (from_e164 = $1 OR to_e164 = $1) LIMIT 1`;
const MANDANTEN_SQL = `SELECT DISTINCT tenant_id AS id FROM anruf_frist WHERE art = 'beginn' ORDER BY tenant_id`;
const BEGINN_SQL = `SELECT call_id, tenant_id, faellig_um FROM anruf_frist WHERE art = 'beginn'`;

const GEFUNDENE_ANRUFE = z.array(z.object({ id: z.string(), tenant_id: z.string() }));
const VERGEBENE_KONVERSATIONEN = z.array(z.object({ kennung: z.string() }));
const KUNDEN = z.array(z.object({ id: z.string() }));
const BEGINNE = z.array(z.object({ call_id: z.string(), tenant_id: z.string(), faellig_um: z.date() }));

type GefundenerAnruf = z.infer<typeof GEFUNDENE_ANRUFE>[number];
export type Anrufschluessel = keyof typeof NACH_SCHLUESSEL_SQL;

interface Beginn {
  callId: string;
  tenantId: string;
  abgehobenUm: Date;
}

export interface AnrufFinden {
  nachSchluessel: (schluessel: Anrufschluessel, wert: unknown) => Promise<GefundenerAnruf[]>;
  konversationenAndererAnrufe: (callId: string, kennungen: string[]) => Promise<Set<string>>;
  nummerImAnruf: (e164: string | null) => Promise<boolean>;
  laufendeBeginne: () => Promise<Beginn[]>;
}

const kannGespeichertSein = (wert: unknown): boolean => !String(wert).includes(NULLZEICHEN);

export async function findeAnrufZuKennung(
  client: Leser<unknown>,
  kennung: unknown,
  rahmen: Omit<Angaben, "werte"> = {},
): Promise<{ callId: string; tenantId: string } | null> {
  if (!kannGespeichertSein(kennung)) return null;
  const zeilen = await liesUeberAlleKundenMitVerbindung(client, NACH_KENNUNG_SQL, { ...rahmen, werte: [kennung] });
  const [anruf] = GEFUNDENE_ANRUFE.parse(zeilen);
  return anruf ? { callId: anruf.id, tenantId: anruf.tenant_id } : null;
}

export const kundenMitLaufendenAnrufen = async (client: Leser<unknown>): Promise<string[]> =>
  KUNDEN.parse(await liesUeberAlleKundenMitVerbindung(client, MANDANTEN_SQL)).map(({ id }) => id);

export function macheAnrufFinden(runner: Runner<[client: Verbindung]>): AnrufFinden {
  const nachWert = async (festeAbfrage: string, wert: string | null): Promise<GefundenerAnruf[]> =>
    kannGespeichertSein(wert) ? GEFUNDENE_ANRUFE.parse(await liesUeberAlleKunden(runner, festeAbfrage, { werte: [wert] })) : [];

  return {
    nachSchluessel: (schluessel, wert) => nachWert(NACH_SCHLUESSEL_SQL[schluessel], String(wert)),
    async konversationenAndererAnrufe(callId, kennungen) {
      const werte = [kennungen.filter(kannGespeichertSein), callId];
      const zeilen = VERGEBENE_KONVERSATIONEN.parse(await liesUeberAlleKunden(runner, VERGEBENE_KONVERSATIONEN_SQL, { werte }));
      return new Set(zeilen.map(({ kennung }) => kennung));
    },
    nummerImAnruf: async (e164) => (await nachWert(NUMMER_IM_ANRUF_SQL, e164)).length > 0,
    laufendeBeginne: async () =>
      BEGINNE.parse(await liesUeberAlleKunden(runner, BEGINN_SQL)).map((zeile) => ({
        callId: zeile.call_id,
        tenantId: zeile.tenant_id,
        abgehobenUm: zeile.faellig_um,
      })),
  };
}
