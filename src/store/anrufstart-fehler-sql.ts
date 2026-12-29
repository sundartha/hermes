import { schluesselHash } from "./anruf-schluessel.ts";

const ABGELAUFENE_LOESCHEN_SQL = "DELETE FROM anrufstart_fehler WHERE gemeldet_um < now() - interval '1 hour'";
const ABLEGEN_SQL = `INSERT INTO anrufstart_fehler (konversation_hash, grund) VALUES ($1, $2)
  ON CONFLICT (konversation_hash) DO NOTHING`;
const GRUND_SQL = "SELECT grund FROM anrufstart_fehler WHERE konversation_hash = $1";

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { grund: string }[] }>;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

export interface AnrufstartFehlerAblage {
  ablegen: (meldung: { conversationId: string; grund: string }) => Promise<void>;
  grundZu: (conversationId: string) => Promise<string | null>;
}

export function makePostgresAnrufstartFehler(runner: Laeufer): AnrufstartFehlerAblage {
  return {
    ablegen: ({ conversationId, grund }) =>
      runner.withClient(async (client) => {
        await client.query(ABGELAUFENE_LOESCHEN_SQL);
        await client.query(ABLEGEN_SQL, [schluesselHash(conversationId), grund]);
      }),
    grundZu: (conversationId) =>
      runner.withClient(async (client) => {
        const { rows } = await client.query(GRUND_SQL, [schluesselHash(conversationId)]);
        return rows[0]?.grund ?? null;
      }),
  };
}
