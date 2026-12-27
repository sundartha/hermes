import * as ops from "./state-ops.js";
import { inMandantTransaktion as mandantTransaktion } from "./nutzung-pg.js";
import { fehlerText } from "../utils/eingang.ts";
import { AUSWERTUNG } from "../begriffe/eingang.ts";

interface Zeile {
  id: string;
  [spalte: string]: unknown;
}

interface PosteingangZeile extends Zeile {
  offen_anzahl: number;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: PosteingangZeile[] }>;
}

interface Anruf {
  id: string;
  auswertung?: string | null;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  schreiber: Abhaengigkeiten["runner"];
  zeilenZuAnrufen: (anrufe: Zeile[], segmente: Zeile[], punkte: Zeile[]) => Anruf[];
}

interface AbrufOptionen {
  limit: number;
  includeSeen: boolean;
  offeneTexte: (callId: string) => unknown;
  uhr: () => Date;
}

interface Abruf {
  entries: unknown[];
  remaining: number;
  marked: number;
}

interface PosteingangAnrufe {
  abrufen: (tenantId: string, optionen: AbrufOptionen) => Promise<Abruf>;
}

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: () => Promise<T>) => Promise<T>;

const inMandantTransaktion: InTransaktion = mandantTransaktion;
const OFFEN_BEDINGUNG = `tenant_id = $1 AND inbox_entry_at IS NOT NULL AND ($2 OR inbox_seen_at IS NULL)`;
const OFFENE_ZULETZT = `(NOT $2 AND auswertung IS NOT DISTINCT FROM '${AUSWERTUNG.OFFEN}')`;
const LESEN_SQL = `WITH wahl AS (SELECT * FROM call WHERE ${OFFEN_BEDINGUNG} ORDER BY ${OFFENE_ZULETZT}, started_at COLLATE "C", seq LIMIT $3)
  SELECT wahl.*, (SELECT count(*)::int FROM call WHERE ${OFFEN_BEDINGUNG}) AS offen_anzahl
  FROM (SELECT 1) AS anker LEFT JOIN wahl ON true ORDER BY ${OFFENE_ZULETZT}, wahl.started_at COLLATE "C", wahl.seq`;
const MARKIEREN_SQL = `UPDATE call SET inbox_seen_at = $1 WHERE tenant_id = $2 AND id = ANY($3) AND inbox_seen_at IS NULL RETURNING id`;
const FEHLER = "[pg] posteingang lesen fehlgeschlagen:";

const inAuswertung = (anruf: Anruf): boolean => anruf.auswertung === AUSWERTUNG.OFFEN;

const eintragAnsicht = (anruf: Anruf, offeneTexte: unknown): unknown => ops.inboxEntryView(anruf, offeneTexte);

export function macheAnrufePosteingangSql({ runner, schreiber, zeilenZuAnrufen }: Abhaengigkeiten): PosteingangAnrufe {
  const gemeldet = <T>(verbindung: Abhaengigkeiten["runner"], arbeit: (client: Client) => Promise<T>): Promise<T> =>
    verbindung.withClient(arbeit).catch((err: unknown) => {
      console.error(FEHLER, fehlerText(err));
      throw err;
    });
  const lesen = (tenantId: string, { includeSeen, limit }: { includeSeen: boolean; limit: number }) =>
    gemeldet(runner, (client) =>
      inMandantTransaktion(client, tenantId, async () => {
        const { rows: alle } = await client.query(LESEN_SQL, [tenantId, includeSeen, limit]);
        return { rows: alle.filter((zeile) => zeile.id), anzahl: alle[0]?.offen_anzahl ?? 0 };
      }));
  const markieren = (tenantId: string, ids: string[], atIso: string) =>
    gemeldet(schreiber, (client) =>
      inMandantTransaktion(client, tenantId, async () =>
        (await client.query(MARKIEREN_SQL, [atIso, tenantId, ids])).rows.map((zeile) => zeile.id)));
  return {
    async abrufen(tenantId, { limit, includeSeen, offeneTexte, uhr }) {
      const gelesen = await lesen(tenantId, { includeSeen, limit });
      const anrufe = zeilenZuAnrufen(gelesen.rows, [], []);
      const zuMarkieren = includeSeen ? [] : anrufe.filter((call) => !inAuswertung(call)).map((call) => call.id);
      const markiert = new Set(zuMarkieren.length > 0 ? await markieren(tenantId, zuMarkieren, uhr().toISOString()) : []);
      const entries = anrufe
        .filter((call) => includeSeen || inAuswertung(call) || markiert.has(call.id))
        .map((call) => eintragAnsicht(call, offeneTexte(call.id)));
      return { entries, remaining: gelesen.anzahl - anrufe.length, marked: markiert.size };
    },
  };
}
