export interface UebersetzungOrt {
  tenantId: string;
  callId: string;
  sprache: string;
}

export interface UebersetzungAblage {
  lesen: (ort: UebersetzungOrt) => Promise<string | null>;
  ablegen: (ort: UebersetzungOrt, text: string) => Promise<string>;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { text: string }[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

const LESEN_SQL = `SELECT text FROM zusammenfassung_uebersetzt WHERE call_id = $1 AND sprache = $2 AND tenant_id = $3`;
const ABLEGEN_SQL = `INSERT INTO zusammenfassung_uebersetzt (call_id, sprache, tenant_id, text) VALUES ($1, $2, $3, $4)
  ON CONFLICT DO NOTHING`;

const ortWerte = ({ callId, sprache, tenantId }: UebersetzungOrt) => [callId, sprache, tenantId];

export function makePostgresZusammenfassungUebersetzt(runner: Runner): UebersetzungAblage {
  const lesen: UebersetzungAblage["lesen"] = async (ort) => {
    const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, ortWerte(ort)));
    return rows[0]?.text ?? null;
  };
  return {
    lesen,
    ablegen: async (ort, text) => {
      await runner.withClient((client) => client.query(ABLEGEN_SQL, [...ortWerte(ort), text]));
      return (await lesen(ort)) ?? text;
    },
  };
}

export function macheZusammenfassungFassade(offenes: () => UebersetzungAblage | null | undefined): UebersetzungAblage {
  return {
    lesen: (ort) => offenes()?.lesen(ort) ?? Promise.resolve(null),
    ablegen: (ort, text) => offenes()?.ablegen(ort, text) ?? Promise.resolve(text),
  };
}
