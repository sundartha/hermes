import { fehlerText } from "../utils/eingang.ts";
import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { imMandantenArbeit, inTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";

const ANRUFE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;
const SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 ORDER BY id ASC`;
const PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 ORDER BY seq DESC`;
const ansichtFelder = (spalten: readonly string[]): string => `SELECT ${spalten.map((spalte) => `c.${spalte}`).join(", ")},
  CASE WHEN c.status = '${ANRUF_AKTIV}' THEN (SELECT json_agg(json_build_object(
      'call_id', s.call_id, 'role', s.role, 'text', s.text, 'at', s.at) ORDER BY s.id)
    FROM transcript_segment s WHERE s.call_id = c.id AND s.tenant_id = c.tenant_id) END AS segmente,
  (SELECT json_agg(json_build_object(
      'id', a.id, 'call_id', a.call_id, 'text', a.text, 'type', a.type, 'done', a.done, 'created_at', a.created_at, 'seq', a.seq))
    FROM action_item a WHERE a.call_id = c.id AND a.tenant_id = c.tenant_id) AS punkte`;
const anrufeSql = (spalten: readonly string[]): string => `${ansichtFelder(spalten)},
  m.meldungen
  FROM call c
  LEFT JOIN (SELECT n.call_id, json_agg(json_build_object(
      'id', n.id, 'title', n.title, 'body', n.body, 'call_id', n.call_id, 'reason', n.reason, 'at', n.at, 'seq', n.seq)) AS meldungen
    FROM notification n WHERE n.tenant_id = $1 GROUP BY n.call_id) m ON m.call_id = c.id
  WHERE c.tenant_id = $1 ORDER BY c.seq DESC LIMIT $2`;
const einzelnSql = (spalten: readonly string[]): string => `${ansichtFelder(spalten)}
  FROM call c WHERE c.id = $1 AND c.tenant_id = $2`;
const SEIT_SQL = `SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1 AND started_at >= $2 COLLATE "C"`;
const FEHLER = "[pg] anruf-export lesen fehlgeschlagen:";

interface Zeile {
  tenant_id?: string;
  id: string;
  anzahl?: number;
  segmente?: Zeile[] | null;
  punkte?: ZeileMitFolge[] | null;
  meldungen?: ZeileMitFolge[] | null;
  [spalte: string]: unknown;
}

interface ZeileMitFolge extends Zeile {
  seq: number;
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
  schluesselZu: (client: Client, callId: string) => Promise<{ callId: string; tenantId: string } | null>;
  zeilenZuAnrufen: ZeilenZuAnrufen;
  ansichtSpalten: readonly string[];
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

interface Meldung {
  id: string;
  title: unknown;
  body: unknown;
  callId: unknown;
  reason: unknown;
  at: unknown;
}

interface AnrufeFuerAnsicht extends AnrufeMitAufgaben {
  notifications: Meldung[];
}

interface AnrufExport {
  lies: (tenantId: string) => Promise<AnrufeMitAufgaben>;
  zaehleSeit: (tenantId: string, seitIso: string) => Promise<number>;
  fuerAnsicht: (tenantId: string, optionen?: { hoechstens?: number }) => Promise<AnrufeFuerAnsicht>;
  einzelnFuerAnsicht: (callId: string) => Promise<{ id: string } | null>;
}

function zeileZuAufgabe({ id, call_id: callId, text, type, done, created_at: createdAt }: Zeile): Aufgabe {
  return { id, callId, text, type, done, createdAt };
}

function zeileZuMeldung({ id, title, body, call_id: callId, reason, at }: Zeile): Meldung {
  return { id, title, body, callId, reason, at };
}

const neuesteZuerst = (zeilen: ZeileMitFolge[]): ZeileMitFolge[] => zeilen.sort((links, rechts) => rechts.seq - links.seq);

export function macheAnrufExport({ runner, schluesselZu, zeilenZuAnrufen, ansichtSpalten }: Abhaengigkeiten): AnrufExport {
  const abfrageFuerAnsicht = anrufeSql(ansichtSpalten);
  const abfrageEinzeln = einzelnSql(ansichtSpalten);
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
  const ausAnsicht = (rows: Zeile[]): AnrufeMitAufgaben =>
    mitAufgaben(rows, rows.flatMap((zeile) => zeile.segmente ?? []), neuesteZuerst(rows.flatMap((zeile) => zeile.punkte ?? [])));
  return {
    lies: (tenantId: string) =>
      imKontext(tenantId, async (client) => {
        const anrufe = (await client.query(ANRUFE_SQL, [tenantId])).rows;
        const segmente = (await client.query(SEGMENTE_SQL, [tenantId])).rows;
        const punkte = (await client.query(PUNKTE_SQL, [tenantId])).rows;
        return mitAufgaben(anrufe, segmente, punkte);
      }),
    zaehleSeit: (tenantId: string, seitIso: string) =>
      imKontext(tenantId, async (client) => {
        const { rows } = await client.query(SEIT_SQL, [tenantId, seitIso]);
        return rows[0]?.anzahl ?? 0;
      }),
    fuerAnsicht: (tenantId: string, { hoechstens }: { hoechstens?: number } = {}) =>
      imKontext(tenantId, async (client) => {
        const { rows } = await client.query(abfrageFuerAnsicht, [tenantId, hoechstens ?? null]);
        const meldungen = neuesteZuerst(rows.flatMap((zeile) => zeile.meldungen ?? []));
        return {
          ...ausAnsicht(rows),
          notifications: meldungen.map(zeileZuMeldung),
        };
      }),
    einzelnFuerAnsicht: (callId: string) =>
      runner.withClient((client) =>
        inTransaktion(client, {}, async () => {
          const schluessel = await schluesselZu(client, callId);
          if (!schluessel) return null;
          await kundeFestlegen(client, schluessel.tenantId);
          const { rows } = await client.query(abfrageEinzeln, [schluessel.callId, schluessel.tenantId]);
          return ausAnsicht(rows).calls[0] ?? null;
        }),
      ),
  };
}
