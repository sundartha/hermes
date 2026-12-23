import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.ts";

const OFFENE_SQL = `SELECT call.*, EXISTS (SELECT 1 FROM usage_event
    WHERE usage_event.tenant_id = $1 AND usage_event.call_id = call.id AND usage_event.kind = $3) AS ereignis_vorhanden
  FROM call WHERE tenant_id = $1 AND status <> $4 AND ended_at >= $2 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL ORDER BY seq ASC`;
const NAECHSTES_SQL = `SELECT min(anruf_frist_lesbar(ended_at, '-infinity')) AS ab FROM call
  WHERE status <> $3 AND ended_at >= $4 COLLATE "C"
    AND answered_at IS NOT NULL AND ended_at COLLATE "C" > answered_at COLLATE "C" AND billed_at IS NULL`;

interface Zeile {
  tenant_id?: string;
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
  return async (seitIso: string): Promise<OffeneSprachminute<Anruf>[]> =>
    (
      await jeMandantMitArbeit<OffeneSprachminute<Anruf>[], Zeile>(runner, {
        art: "sprachminute",
        bis: "infinity",
        arbeit: async (client, tenantId) => {
          const { rows } = await client.query(OFFENE_SQL, [tenantId, seitIso, USAGE_EVENT_KIND.VOICE_MINUTE, ANRUF_AKTIV]);
          return rows.map((zeile) => ({ call: zeileZuAnruf(zeile), ereignisVorhanden: zeile.ereignis_vorhanden }));
        },
        naechstesSql: NAECHSTES_SQL,
        werte: [ANRUF_AKTIV, seitIso],
      })
    ).flat();
}
