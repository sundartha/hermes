import { USAGE_EVENT_KIND, ANRUF_AKTIV } from "../begriffe/eingang.ts";
import type { Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";

const OFFENE_SQL = `SELECT call.*, EXISTS (SELECT 1 FROM usage_event
    WHERE usage_event.tenant_id = call.tenant_id AND usage_event.call_id = call.id AND usage_event.kind = $2) AS ereignis_vorhanden
  FROM call WHERE status <> $3 AND ended_at >= $1 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL
  ORDER BY tenant_id, seq`;

interface Zeile {
  id: string;
  ereignis_vorhanden: boolean;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten<Anruf> {
  runner: { withClient: <T>(arbeit: (client: Client, verwerfen: Verwerfen) => Promise<T>) => Promise<T> };
  zeileZuAnruf: (zeile: Zeile) => Anruf;
}

export interface OffeneSprachminute<Anruf> {
  call: Anruf;
  ereignisVorhanden: boolean;
}

export function macheOffeneSprachminutenSql<Anruf>({ runner, zeileZuAnruf }: Abhaengigkeiten<Anruf>) {
  return async (seitIso: string): Promise<OffeneSprachminute<Anruf>[]> =>
    (await liesUeberAlleKunden(runner, OFFENE_SQL, { werte: [seitIso, USAGE_EVENT_KIND.VOICE_MINUTE, ANRUF_AKTIV] })).map((zeile) => ({
      call: zeileZuAnruf(zeile),
      ereignisVorhanden: zeile.ereignis_vorhanden,
    }));
}
