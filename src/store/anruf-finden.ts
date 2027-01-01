import { z } from "zod";

import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden, liesUeberAlleKundenMitVerbindung, type Angaben, type Leser } from "../db/ueber-alle-kunden.ts";

const NULLZEICHEN = "\u0000";
const NACH_SCHLUESSEL_SQL = {
  streamToken: "SELECT id, tenant_id FROM call WHERE stream_token = $1 ORDER BY tenant_id, id",
  konversation: "SELECT id, tenant_id FROM call WHERE elevenlabs_conversation_id = $1 ORDER BY tenant_id, id",
} as const;
const NACH_KENNUNG_SQL = "SELECT id, tenant_id FROM call WHERE id = $1 OR twilio_sid = $1 ORDER BY (id = $1) DESC, tenant_id, id LIMIT 1";
const VERGEBENE_KONVERSATIONEN_SQL =
  "SELECT DISTINCT elevenlabs_conversation_id AS kennung FROM call WHERE elevenlabs_conversation_id = ANY($1::text[]) AND id <> $2";
const NUMMER_IM_ANRUF_SQL = `SELECT id, tenant_id FROM call WHERE status = '${ANRUF_AKTIV}' AND (from_e164 = $1 OR to_e164 = $1) LIMIT 1`;

const GEFUNDENER_ANRUF = z.object({ id: z.string(), tenant_id: z.string() });
type GefundenerAnruf = z.infer<typeof GEFUNDENER_ANRUF>;

interface VergebeneKonversation {
  kennung: string;
}

interface Laeufer {
  withClient: Parameters<typeof liesUeberAlleKunden<GefundenerAnruf & VergebeneKonversation>>[0]["withClient"];
}

interface AnrufFinden {
  nachSchluessel: (schluessel: keyof typeof NACH_SCHLUESSEL_SQL, wert: unknown) => Promise<GefundenerAnruf[]>;
  konversationenAndererAnrufe: (callId: string, kennungen: string[]) => Promise<Set<string>>;
  nummerImAnruf: (e164: string) => Promise<boolean>;
}

const kannGespeichertSein = (wert: unknown): boolean => !String(wert).includes(NULLZEICHEN);

export async function findeAnrufZuKennung(
  client: Leser<unknown>,
  kennung: unknown,
  rahmen: Omit<Angaben, "werte"> = {},
): Promise<{ callId: string; tenantId: string } | null> {
  if (!kannGespeichertSein(kennung)) return null;
  const zeilen = await liesUeberAlleKundenMitVerbindung(client, NACH_KENNUNG_SQL, { ...rahmen, werte: [kennung] });
  const [anruf] = z.array(GEFUNDENER_ANRUF).parse(zeilen);
  return anruf ? { callId: anruf.id, tenantId: anruf.tenant_id } : null;
}

export function macheAnrufFinden(runner: Laeufer): AnrufFinden {
  const nachWert = async (festeAbfrage: string, wert: string): Promise<GefundenerAnruf[]> =>
    kannGespeichertSein(wert) ? liesUeberAlleKunden(runner, festeAbfrage, { werte: [wert] }) : [];

  return {
    nachSchluessel: (schluessel, wert) => nachWert(NACH_SCHLUESSEL_SQL[schluessel], String(wert)),
    async konversationenAndererAnrufe(callId, kennungen) {
      const werte = [kennungen.filter(kannGespeichertSein), callId];
      const zeilen = await liesUeberAlleKunden(runner, VERGEBENE_KONVERSATIONEN_SQL, { werte });
      return new Set(zeilen.map(({ kennung }) => kennung));
    },
    nummerImAnruf: async (e164) => (await nachWert(NUMMER_IM_ANRUF_SQL, e164)).length > 0,
  };
}
