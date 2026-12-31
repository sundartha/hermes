import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";

type Texte = Record<string, string>;

interface UebersetzungOrt {
  tenantId: string;
  callId: string;
  sprache: string;
}

export interface UebersetzungAblage {
  lesen: (orte: { tenantId: string; callIds: string[]; sprache: string }) => Promise<Map<string, Texte>>;
  ablegen: (ort: UebersetzungOrt, texte: Texte) => Promise<Texte>;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { call_id: string; texte: Texte }[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

const LESEN_SQL = `SELECT call_id, texte FROM zusammenfassung_uebersetzt
  WHERE call_id = ANY($1::text[]) AND sprache = $2 AND tenant_id = $3 AND texte IS NOT NULL`;
const ABLEGEN_SQL = `INSERT INTO zusammenfassung_uebersetzt AS alt (call_id, sprache, tenant_id, texte) VALUES ($1, $2, $3, $4::jsonb)
  ON CONFLICT (call_id, sprache) DO UPDATE SET texte = EXCLUDED.texte || COALESCE(alt.texte, '{}'::jsonb)
  WHERE alt.tenant_id = EXCLUDED.tenant_id
  RETURNING call_id, texte`;

export function makePostgresErgebnisUebersetzt(runner: Runner, schreiber: Runner): UebersetzungAblage {
  return {
    lesen: async ({ tenantId, callIds, sprache }) => {
      const { rows } = await runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => client.query(LESEN_SQL, [callIds, sprache, tenantId])),
      );
      return new Map(rows.map(({ call_id: callId, texte }) => [callId, texte]));
    },
    ablegen: async ({ tenantId, callId, sprache }, texte) => {
      const werte = [callId, sprache, tenantId, JSON.stringify(texte)];
      const { rows } = await schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => client.query(ABLEGEN_SQL, werte)),
      );
      return rows[0]?.texte ?? texte;
    },
  };
}

export function macheErgebnisUebersetztFassade(offenes: () => UebersetzungAblage): UebersetzungAblage {
  return {
    lesen: (orte) => offenes().lesen(orte),
    ablegen: (ort, texte) => offenes().ablegen(ort, texte),
  };
}
