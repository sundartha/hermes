import { MS_PER_MINUTE } from "../utils/timer.ts";
import { angehalteneZeit } from "../utils/zeitquelle.ts";

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

export interface FaelligeNachfrage {
  callId: string;
  lebteUm: string | null;
}

export interface LeitungNachfrageSpeicher {
  faelligeNachfragen: (anfrage: { limit: number }) => Promise<FaelligeNachfrage[]>;
  vermerkeLeitungLebt: (vermerk: { callId: string; lebteUm: string }) => Promise<void>;
}

const ABSTAND_MS = MS_PER_MINUTE;
const JETZT = "COALESCE($2::timestamptz, now())";

const FAELLIG_SQL = `WITH kandidaten AS (
  SELECT call_id, row_number() OVER (PARTITION BY tenant_id ORDER BY nachfrage_um NULLS FIRST, call_id) AS platz
  FROM anruf_frist WHERE art = 'beginn' AND (nachfrage_um IS NULL OR nachfrage_um <= ${JETZT})),
gesperrt AS (
  SELECT f.call_id FROM anruf_frist f JOIN kandidaten k USING (call_id)
  WHERE f.art = 'beginn' AND (f.nachfrage_um IS NULL OR f.nachfrage_um <= ${JETZT})
  ORDER BY k.platz, f.nachfrage_um NULLS FIRST LIMIT $1 FOR UPDATE OF f SKIP LOCKED)
UPDATE anruf_frist f SET nachfrage_um = ${JETZT} + $3::double precision * interval '1 millisecond'
FROM gesperrt g
WHERE f.call_id = g.call_id AND f.art = 'beginn' AND (f.nachfrage_um IS NULL OR f.nachfrage_um <= ${JETZT})
RETURNING f.call_id, f.lebte_um`;
const LEBT_SQL = "UPDATE anruf_frist SET lebte_um = $2::timestamptz WHERE call_id = $1 AND art = 'beginn'";

export function macheLeitungNachfrageSql(runner: Laeufer): LeitungNachfrageSpeicher {
  const frage = (sql: string, werte: unknown[]) => runner.withClient(async (client) => (await client.query(sql, werte)).rows);
  return {
    faelligeNachfragen: async ({ limit }) =>
      (await frage(FAELLIG_SQL, [limit, angehalteneZeit(), ABSTAND_MS])).map((zeile) => ({
        callId: String(zeile["call_id"]),
        lebteUm: zeile["lebte_um"] == null ? null : new Date(Number(zeile["lebte_um"])).toISOString(),
      })),
    vermerkeLeitungLebt: async ({ callId, lebteUm }) => {
      await frage(LEBT_SQL, [callId, lebteUm]);
    },
  };
}
