import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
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

interface Abhaengigkeiten {
  schreibeMitVerbindung: <T>(callId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;
  schluesselZu: (client: Client, id: string) => Promise<{ callId: string; tenantId: string } | null>;
  anrufAusZeile: (client: Client, zeile: unknown) => Promise<Anruf>;
}

export type AnrufZeileAendern = (aenderung: Aenderung) => Promise<Anruf | null>;

export function macheAnrufZeileAendern({ schreibeMitVerbindung, schluesselZu, anrufAusZeile }: Abhaengigkeiten): AnrufZeileAendern {
  async function gesperrtAendern(client: Client, aenderung: Aenderung): Promise<Anruf | null> {
    const { callId, anwenden, kopie } = aenderung;
    const schluessel = await schluesselZu(client, callId);
    if (!schluessel) return null;
    await client.query(MANDANT_SQL, [schluessel.tenantId]);
    const [zeile] = (await client.query(SPERREN_SQL, [schluessel.tenantId, schluessel.callId])).rows;
    if (!zeile) return null;
    const anruf = await anrufAusZeile(client, zeile);
    if (anwenden({ calls: [anruf] }, anruf.id) === false) return anruf;
    const paare: readonly Spaltenpaar[] = aenderung.spalten ?? SPALTEN[aenderung.feld];
    const werte = paare.map(([, eigenschaft]) => [eigenschaft, anruf[eigenschaft] ?? null] as const);
    const zeilenwerte = paare.map(([, eigenschaft, wandeln]) => (wandeln ? wandeln(anruf[eigenschaft] ?? null) : (anruf[eigenschaft] ?? null)));
    await client.query(schreibenSql(paare), [schluessel.tenantId, anruf.id, ...zeilenwerte]);
    if (kopie) Object.assign(kopie, Object.fromEntries(werte));
    return anruf;
  }

  return (aenderung) =>
    schreibeMitVerbindung(aenderung.callId, async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(FRIST_SQL, [String(LEITUNGSPLATZ_DB_FRIST_MS)]);
        const anruf = await gesperrtAendern(client, aenderung);
        await client.query("COMMIT");
        return anruf;
      } catch (fehler) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw fehler;
      }
    });
}
