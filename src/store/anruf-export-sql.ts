import { fehlerText } from "../utils/eingang.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.ts";

export const ANRUFE_NAECHSTES_SQL = `SELECT CASE WHEN EXISTS (SELECT 1 FROM call) THEN '-infinity'::timestamptz END AS ab`;
const ANRUFE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;
const SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 ORDER BY id ASC`;
const PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 ORDER BY seq DESC`;
const NEUESTE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2`;
const NEUESTE_SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 AND call_id = ANY($2) ORDER BY id ASC`;
const NEUESTE_PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 AND call_id = ANY($2) ORDER BY seq DESC`;
const SEIT_SQL = `SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1 AND started_at >= $2 COLLATE "C"`;
const FEHLER = "[pg] anruf-export lesen fehlgeschlagen:";

interface Zeile {
  tenant_id?: string;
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

interface Aufgabe {
  id: string;
  callId: unknown;
  text: unknown;
  type: unknown;
  done: unknown;
  createdAt: unknown;
}

interface AnrufeMitAufgaben {
  calls: { id: string }[];
  actionItems: Aufgabe[];
}

interface AnrufExport {
  lies: (tenantId: string) => Promise<AnrufeMitAufgaben>;
  berichte: () => Promise<{ id: string }[]>;
  zaehleSeit: (tenantId: string, seitIso: string) => Promise<number>;
  neueste: (tenantId: string, limit: number) => Promise<AnrufeMitAufgaben>;
}

function zeileZuAufgabe({ id, call_id: callId, text, type, done, created_at: createdAt }: Zeile): Aufgabe {
  return { id, callId, text, type, done, createdAt };
}

export function macheAnrufExport({ runner, zeilenZuAnrufen }: Abhaengigkeiten): AnrufExport {
  const lesend = <T>(lesen: (client: Client) => Promise<T>): Promise<T> =>
    runner.withClient(lesen).catch((err: unknown) => {
      console.error(FEHLER, fehlerText(err));
      throw err;
    });
  const imKontext = <T>(tenantId: string, lesen: (client: Client) => Promise<T>): Promise<T> =>
    lesend((client) => imMandantenArbeit(client, { tenantId }, () => lesen(client)));
  const mitAufgaben = (anrufe: Zeile[], segmente: Zeile[], punkte: Zeile[]): AnrufeMitAufgaben => ({
    calls: zeilenZuAnrufen(anrufe, segmente, punkte),
    actionItems: punkte.map(zeileZuAufgabe),
  });
  return {
    lies: (tenantId: string) =>
      imKontext(tenantId, async (client) => {
        const anrufe = (await client.query(ANRUFE_SQL, [tenantId])).rows;
        const segmente = (await client.query(SEGMENTE_SQL, [tenantId])).rows;
        const punkte = (await client.query(PUNKTE_SQL, [tenantId])).rows;
        return mitAufgaben(anrufe, segmente, punkte);
      }),
    berichte: async () =>
      (
        await jeMandantMitArbeit<{ id: string }[], Zeile>(runner, {
          art: "anrufe",
          bis: "infinity",
          arbeit: async (client, tenantId) => {
            const { rows } = await client.query(ANRUFE_SQL, [tenantId]);
            return zeilenZuAnrufen(rows, [], []);
          },
          naechstesSql: ANRUFE_NAECHSTES_SQL,
        }).catch((err: unknown) => {
          console.error(FEHLER, fehlerText(err));
          throw err;
        })
      ).flat(),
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
        return mitAufgaben(anrufe, segmente, punkte);
      }),
  };
}
