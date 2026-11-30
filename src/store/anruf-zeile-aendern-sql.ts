import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/speicher.ts";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)`;
const MANDANT_SQL = `SELECT set_config('app.current_tenant', $1, true)`;
const SPERREN_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND id = $2 FOR UPDATE`;
const SCHREIBEN_SQL = Object.freeze({
  failureReason: `UPDATE call SET failure_reason = $3 WHERE tenant_id = $1 AND id = $2`,
});

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: unknown[] }>;
}

interface Anruf {
  id: string;
  failureReason?: string | null;
}

interface Aenderung {
  callId: string;
  feld: keyof typeof SCHREIBEN_SQL;
  anwenden: (bestand: { calls: Anruf[] }, callId: string) => unknown;
}

interface Abhaengigkeiten {
  einreihen: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
  schluesselZu: (client: Client, id: string) => Promise<{ callId: string; tenantId: string } | null>;
  anrufAusZeile: (client: Client, zeile: unknown) => Promise<Anruf>;
}

export type AnrufZeileAendern = (aenderung: Aenderung) => Promise<Anruf | null>;

export function macheAnrufZeileAendern({ einreihen, schluesselZu, anrufAusZeile }: Abhaengigkeiten): AnrufZeileAendern {
  async function gesperrtAendern(client: Client, { callId, feld, anwenden }: Aenderung): Promise<Anruf | null> {
    const schluessel = await schluesselZu(client, callId);
    if (!schluessel) return null;
    await client.query(MANDANT_SQL, [schluessel.tenantId]);
    const [zeile] = (await client.query(SPERREN_SQL, [schluessel.tenantId, schluessel.callId])).rows;
    if (!zeile) return null;
    const anruf = await anrufAusZeile(client, zeile);
    anwenden({ calls: [anruf] }, anruf.id);
    await client.query(SCHREIBEN_SQL[feld], [schluessel.tenantId, anruf.id, anruf[feld]]);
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
