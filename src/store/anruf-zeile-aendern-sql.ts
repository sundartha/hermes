import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const SPERREN_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND id = $2 FOR UPDATE`;
export type Spalte = readonly [string, string, ((wert: unknown) => unknown)?];

const SPALTEN: Readonly<Record<string, readonly Spalte[]>> = Object.freeze({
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
});
type Feld = string;

const ERSTER_WERT = 3;
const schreibenSql = (spalten: readonly Spalte[]) =>
  `UPDATE call SET ${spalten.map(([spalte], index) => `${spalte} = $${String(index + ERSTER_WERT)}`).join(", ")} WHERE tenant_id = $1 AND id = $2`;
const SCHREIBEN_SQL: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(SPALTEN).map(([feld, spalten]) => [feld, schreibenSql(spalten)])),
);

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[] }>;
}

interface Anruf {
  id: string;
  [eigenschaft: string]: unknown;
}

interface Aenderung {
  callId: string;
  feld?: Feld;
  spalten?: readonly Spalte[];
  kopie?: Anruf | null | undefined;
  anwenden: (bestand: { calls: Anruf[] }, callId: string) => unknown;
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  schluesselZu: (client: Client, id: string) => Promise<{ callId: string; tenantId: string } | null>;
  anrufAusZeile: (client: Client, zeile: unknown) => Promise<Anruf>;
}

function schreibweg({ feld, spalten }: { feld: string | undefined; spalten: readonly Spalte[] | undefined }): { liste: readonly Spalte[]; sql: string } {
  const liste = spalten ?? SPALTEN[feld ?? ""] ?? [];
  const sql = spalten ? schreibenSql(spalten) : SCHREIBEN_SQL[feld ?? ""];
  if (!sql || liste.length === 0) throw new Error("kein Anruffeld zum Schreiben");
  return { liste, sql };
}

export type AnrufZeileAendern = (aenderung: Aenderung) => Promise<Anruf | null>;

export function macheAnrufZeileAendern({ einreihen, schluesselZu, anrufAusZeile }: Abhaengigkeiten): AnrufZeileAendern {
  async function gesperrtAendern(client: Client, { callId, feld, spalten, anwenden, kopie }: Aenderung): Promise<Anruf | null> {
    const schluessel = await schluesselZu(client, callId);
    if (!schluessel) return null;
    await client.query(MANDANT_SQL, [schluessel.tenantId]);
    const [zeile] = (await client.query(SPERREN_SQL, [schluessel.tenantId, schluessel.callId])).rows;
    if (!zeile) return null;
    const anruf = await anrufAusZeile(client, zeile);
    anwenden({ calls: [anruf] }, anruf.id);
    const { liste, sql } = schreibweg({ feld, spalten });
    const werte = liste.map(([, eigenschaft, alsWert]) => [eigenschaft, anruf[eigenschaft] ?? null, alsWert] as const);
    await client.query(sql, [
      schluessel.tenantId,
      anruf.id,
      ...werte.map(([, wert, alsWert]) => (alsWert ? alsWert(wert) : wert)),
    ]);
    if (kopie) Object.assign(kopie, Object.fromEntries(werte.map(([eigenschaft, wert]) => [eigenschaft, wert])));
    return anruf;
  }

  return (aenderung) =>
    einreihen(async (client) => {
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
