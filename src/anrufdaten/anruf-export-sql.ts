import { z } from "zod";

import { ANRUF_AKTIV, type GespeicherterAnruf, NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import type { Laeufer, Verbindung } from "./typen.ts";

const ANRUFE_SQL = `SELECT * FROM call WHERE tenant_id = $1 ORDER BY seq DESC`;
const SEGMENTE_SQL = `SELECT * FROM transcript_segment WHERE tenant_id = $1 ORDER BY id ASC`;
const PUNKTE_SQL = `SELECT * FROM action_item WHERE tenant_id = $1 ORDER BY seq DESC`;
const MELDUNGEN_SQL = `SELECT id, title, body, call_id AS "callId", reason, at FROM notification
  WHERE tenant_id = $1 ORDER BY seq DESC`;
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
  FROM call c WHERE c.tenant_id = $2 AND (c.id = $1 OR c.twilio_sid = $1) ORDER BY (c.id = $1) DESC, c.id LIMIT 1`;
const SEIT_SQL = `SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1 AND started_at >= $2 COLLATE "C"`;
const FEHLER = "[pg] anruf-export lesen fehlgeschlagen:";

const ZEILE = z.object({ id: z.string() }).passthrough();
const ZEILE_MIT_FOLGE = ZEILE.extend({ seq: z.number() });
const ZEILEN = z.array(ZEILE);
const ANSICHTEN = z.array(
  ZEILE.extend({
    segmente: z.array(z.unknown()).nullable(),
    punkte: z.array(ZEILE_MIT_FOLGE).nullable(),
    meldungen: z.array(ZEILE_MIT_FOLGE).nullish(),
  }),
);
const MELDUNGEN = z.array(
  z.object({ id: z.string(), title: z.unknown(), body: z.unknown(), callId: z.unknown(), reason: z.unknown(), at: z.unknown() }),
);
const ANZAHL = z.tuple([z.object({ anzahl: z.number() })]);

type Zeile = z.infer<typeof ZEILE>;
type ZeileMitFolge = z.infer<typeof ZEILE_MIT_FOLGE>;
type Meldung = z.infer<typeof MELDUNGEN>[number];
type Ansicht = z.infer<typeof ANSICHTEN>[number];

type ZeilenZuAnrufen = (anrufe: unknown[], segmente: unknown[], punkte: unknown[]) => GespeicherterAnruf[];

interface Abhaengigkeiten {
  runner: Laeufer;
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
  calls: GespeicherterAnruf[];
  actionItems: Aufgabe[];
}

interface AnrufeFuerAnsicht extends AnrufeMitAufgaben {
  notifications: Meldung[];
}

interface AnrufExport {
  lies: (tenantId: string) => Promise<AnrufeMitAufgaben>;
  meldungen: (tenantId: string) => Promise<Meldung[]>;
  zaehleSeit: (tenantId: string, seitIso: string) => Promise<number>;
  fuerAnsicht: (tenantId: string, optionen?: { hoechstens?: number }) => Promise<AnrufeFuerAnsicht>;
  einzelnFuerAnsicht: (tenantId: string, kennung: string) => Promise<GespeicherterAnruf | null>;
}

function zeileZuAufgabe({ id, call_id: callId, text, type, done, created_at: createdAt }: Zeile): Aufgabe {
  return { id, callId, text, type, done, createdAt };
}

function zeileZuMeldung({ id, title, body, call_id: callId, reason, at }: Zeile): Meldung {
  return { id, title, body, callId, reason, at };
}

const neuesteZuerst = (zeilen: ZeileMitFolge[]): ZeileMitFolge[] => zeilen.sort((links, rechts) => rechts.seq - links.seq);

export function macheAnrufExport({ runner, zeilenZuAnrufen, ansichtSpalten }: Abhaengigkeiten): AnrufExport {
  const abfrageFuerAnsicht = anrufeSql(ansichtSpalten);
  const abfrageEinzeln = einzelnSql(ansichtSpalten);
  const lesend = <T>(lesen: (client: Verbindung) => Promise<T>): Promise<T> =>
    runner.withClient(lesen).catch((err: unknown) => {
      console.error(FEHLER, fehlerText(err));
      throw err;
    });
  const imKontext = <T>(tenantId: string, lesen: (client: Verbindung) => Promise<T>): Promise<T> =>
    lesend((client) => imMandantenArbeit(client, { tenantId }, () => lesen(client)));
  const mitAufgaben = (anrufe: unknown[], segmente: unknown[], punkte: Zeile[]): AnrufeMitAufgaben => ({
    calls: zeilenZuAnrufen(anrufe, segmente, punkte),
    actionItems: punkte.map(zeileZuAufgabe),
  });
  const ausAnsicht = (rows: Ansicht[]): AnrufeMitAufgaben =>
    mitAufgaben(rows, rows.flatMap((zeile) => zeile.segmente ?? []), neuesteZuerst(rows.flatMap((zeile) => zeile.punkte ?? [])));
  return {
    lies: (tenantId: string) =>
      imKontext(tenantId, async (client) => {
        const anrufe = (await client.query(ANRUFE_SQL, [tenantId])).rows;
        const segmente = (await client.query(SEGMENTE_SQL, [tenantId])).rows;
        const punkte = ZEILEN.parse((await client.query(PUNKTE_SQL, [tenantId])).rows);
        return mitAufgaben(anrufe, segmente, punkte);
      }),
    meldungen: (tenantId: string) =>
      runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => MELDUNGEN.parse((await client.query(MELDUNGEN_SQL, [tenantId])).rows)),
      ),
    zaehleSeit: (tenantId: string, seitIso: string) =>
      imKontext(tenantId, async (client) => {
        const { rows } = await client.query(SEIT_SQL, [tenantId, seitIso]);
        return ANZAHL.parse(rows)[0].anzahl;
      }),
    fuerAnsicht: (tenantId: string, { hoechstens }: { hoechstens?: number } = {}) =>
      imKontext(tenantId, async (client) => {
        const rows = ANSICHTEN.parse((await client.query(abfrageFuerAnsicht, [tenantId, hoechstens ?? null])).rows);
        const meldungen = neuesteZuerst(rows.flatMap((zeile) => zeile.meldungen ?? []));
        return {
          ...ausAnsicht(rows),
          notifications: meldungen.map(zeileZuMeldung),
        };
      }),
    einzelnFuerAnsicht: (tenantId: string, kennung: string) =>
      runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async () => {
          const { rows } = await client.query(abfrageEinzeln, [kennung, tenantId]);
          return ausAnsicht(ANSICHTEN.parse(rows)).calls[0] ?? null;
        }),
      ),
  };
}
