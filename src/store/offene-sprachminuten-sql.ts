import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
const MANDANTEN_SQL = `SELECT id FROM tenant ORDER BY id`;
const OFFENE_SQL = `SELECT call.*, EXISTS (SELECT 1 FROM usage_event
    WHERE usage_event.tenant_id = $1 AND usage_event.call_id = call.id AND usage_event.kind = $3) AS ereignis_vorhanden
  FROM call WHERE tenant_id = $1 AND status <> $4 AND ended_at >= $2 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL ORDER BY seq ASC`;

interface Zeile {
  id: string;
  ereignis_vorhanden: boolean;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten<Anruf> {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  zeileZuAnruf: (zeile: Zeile) => Anruf;
}

export interface OffeneSprachminute<Anruf> {
  call: Anruf;
  ereignisVorhanden: boolean;
}

export function macheOffeneSprachminutenSql<Anruf>({ runner, zeileZuAnruf }: Abhaengigkeiten<Anruf>) {
  return (seitIso: string): Promise<OffeneSprachminute<Anruf>[]> =>
    runner.withClient(async (client) => {
      const offene: OffeneSprachminute<Anruf>[] = [];
      for (const { id } of (await client.query(MANDANTEN_SQL)).rows) {
        await client.query(KONTEXT_SQL, [id]);
        const { rows } = await client.query(OFFENE_SQL, [id, seitIso, USAGE_EVENT_KIND.VOICE_MINUTE, ANRUF_AKTIV]);
        offene.push(...rows.map((zeile) => ({ call: zeileZuAnruf(zeile), ereignisVorhanden: zeile.ereignis_vorhanden })));
      }
      return offene;
    });
}
