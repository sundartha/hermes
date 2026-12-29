import { inTransaktion, kundeFestlegen, type Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";

const SPERREN_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND id = $2 FOR UPDATE`;
const SPALTEN = Object.freeze({
  failureReason: [["failure_reason", "failureReason"]],
  elevenlabsConversationId: [["elevenlabs_conversation_id", "elevenlabsConversationId"]],
  sipCallId: [["sip_call_id", "sipCallId"]],
  costProfile: [["cost_profile", "costProfile"]],
  actualSender: [
    ["from_actual_e164", "fromActualE164"],
    ["from_source", "fromSource"],
  ],
  callControlId: [["call_control_id", "callControlId"]],
  elCallControlId: [["el_call_control_id", "elCallControlId"]],
} as const);
type Feld = keyof typeof SPALTEN;

const ERSTER_WERT = 3;
export type Spaltenpaar = readonly [spalte: string, eigenschaft: string, wandeln?: (wert: unknown) => unknown];
const schreibenSql = (spalten: readonly Spaltenpaar[]) =>
  `UPDATE call SET ${spalten.map(([spalte], index) => `${spalte} = $${String(index + ERSTER_WERT)}`).join(", ")} WHERE tenant_id = $1 AND id = $2`;

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[] }>;
}

interface Anruf {
  id: string;
  [eigenschaft: string]: unknown;
}

type Ziel = { feld: Feld; spalten?: never } | { spalten: readonly Spaltenpaar[]; feld?: never };

type Aenderung = Ziel & {
  callId: string;
  kopie?: Anruf | null | undefined;
  anwenden: (bestand: { calls: Anruf[] }, callId: string) => unknown;
};

interface Fundstelle {
  callId: string;
  tenantId: string;
}

interface Abhaengigkeiten {
  schreibeMitVerbindung: <T>(callId: string, arbeit: (client: Client, verwerfen?: Verwerfen) => Promise<T>) => Promise<T>;
  findeAnrufZuKennung: (client: Client, kennung: string, rahmen: { verwerfen?: Verwerfen | undefined; fristMs: number }) => Promise<Fundstelle | null>;
  anrufAusZeile: (client: Client, zeile: unknown) => Promise<Anruf>;
}

export type AnrufZeileAendern = (aenderung: Aenderung) => Promise<Anruf | null>;

export function macheAnrufZeileAendern({ schreibeMitVerbindung, findeAnrufZuKennung, anrufAusZeile }: Abhaengigkeiten): AnrufZeileAendern {
  async function gesperrtAendern(client: Client, { tenantId, callId }: Fundstelle, aenderung: Aenderung): Promise<Anruf | null> {
    const { anwenden, kopie } = aenderung;
    await kundeFestlegen(client, tenantId);
    const [zeile] = (await client.query(SPERREN_SQL, [tenantId, callId])).rows;
    if (!zeile) return null;
    const anruf = await anrufAusZeile(client, zeile);
    if (anwenden({ calls: [anruf] }, anruf.id) === false) return anruf;
    const paare: readonly Spaltenpaar[] = aenderung.spalten ?? SPALTEN[aenderung.feld];
    const werte = paare.map(([, eigenschaft]) => [eigenschaft, anruf[eigenschaft] ?? null] as const);
    const zeilenwerte = paare.map(([, eigenschaft, wandeln]) => (wandeln ? wandeln(anruf[eigenschaft] ?? null) : (anruf[eigenschaft] ?? null)));
    await client.query(schreibenSql(paare), [tenantId, anruf.id, ...zeilenwerte]);
    if (kopie) Object.assign(kopie, Object.fromEntries(werte));
    return anruf;
  }

  return (aenderung) =>
    schreibeMitVerbindung(aenderung.callId, async (client, verwerfen) => {
      const rahmen = { verwerfen, fristMs: LEITUNGSPLATZ_DB_FRIST_MS };
      const gefunden = await findeAnrufZuKennung(client, aenderung.callId, rahmen);
      return gefunden && inTransaktion(client, rahmen, () => gesperrtAendern(client, gefunden, aenderung));
    });
}
