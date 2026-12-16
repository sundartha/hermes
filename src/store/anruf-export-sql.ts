import { fehlerText } from "../utils/fehler-text.ts";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
const MANDANTEN_SQL = `SELECT id FROM tenant ORDER BY id`;
const ANRUFE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;
const SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 ORDER BY id ASC`;
const PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 ORDER BY seq DESC`;
const NEUESTE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2`;
const NEUESTE_SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 AND call_id = ANY($2) ORDER BY id ASC`;
const NEUESTE_PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 AND call_id = ANY($2) ORDER BY seq DESC`;
const SEIT_SQL = `SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1 AND started_at >= $2 COLLATE "C"`;
const FEHLER = "[pg] anruf-export lesen fehlgeschlagen:";

interface Zeile {
  id: string;
  anzahl?: number;
  [spalte: string]: unknown;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

type ZeilenZuAnrufen = (anrufe: Zeile[], segmente: Zeile[], punkte: Zeile[]) => { id: string }[];

interface Abhaengigkeiten {
  runner: Runner;
  zeilenZuAnrufen: ZeilenZuAnrufen;
}

interface AnrufExport {
  lies: (tenantId: string) => Promise<{ id: string }[]>;
  berichte: () => Promise<{ id: string }[]>;
  zaehleSeit: (tenantId: string, seitIso: string) => Promise<number>;
  neueste: (tenantId: string, limit: number) => Promise<{ id: string }[]>;
}

export function macheAnrufExport({ runner, zeilenZuAnrufen }: Abhaengigkeiten): AnrufExport {
  const lesend = <T>(lesen: (client: Client) => Promise<T>): Promise<T> =>
    runner.withClient(lesen).catch((err: unknown) => {
      console.error(FEHLER, fehlerText(err));
      throw err;
    });
  const imKontext = <T>(tenantId: string, lesen: (client: Client) => Promise<T>): Promise<T> =>
    lesend(async (client) => {
      await client.query(KONTEXT_SQL, [tenantId]);
      return lesen(client);
    });
  return {
    lies: (tenantId: string) =>
      imKontext(tenantId, async (client) => {
        const anrufe = (await client.query(ANRUFE_SQL, [tenantId])).rows;
        const segmente = (await client.query(SEGMENTE_SQL, [tenantId])).rows;
        const punkte = (await client.query(PUNKTE_SQL, [tenantId])).rows;
        return zeilenZuAnrufen(anrufe, segmente, punkte);
      }),
    berichte: () =>
      lesend(async (client) => {
        const anrufe: { id: string }[] = [];
        for (const { id } of (await client.query(MANDANTEN_SQL)).rows) {
          await client.query(KONTEXT_SQL, [id]);
          anrufe.push(...zeilenZuAnrufen((await client.query(ANRUFE_SQL, [id])).rows, [], []));
        }
        return anrufe;
      }),
    zaehleSeit: (tenantId: string, seitIso: string) =>
      imKontext(tenantId, async (client) => {
        const { rows } = await client.query(SEIT_SQL, [tenantId, seitIso]);
        return rows[0]?.anzahl ?? 0;
      }),
    neueste: (tenantId: string, limit: number) =>
      imKontext(tenantId, async (client) => {
        const anrufe = (await client.query(NEUESTE_SQL, [tenantId, limit])).rows;
        const ids = anrufe.map((zeile) => zeile.id);
        const segmente = (await client.query(NEUESTE_SEGMENTE_SQL, [tenantId, ids])).rows;
        const punkte = (await client.query(NEUESTE_PUNKTE_SQL, [tenantId, ids])).rows;
        return zeilenZuAnrufen(anrufe, segmente, punkte);
      }),
  };
}
