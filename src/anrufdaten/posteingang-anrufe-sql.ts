import { z } from "zod";

import { aufgabenWieSchritte, AUSWERTUNG, ergebnisAnsicht, NUTZUNG_DB_FRIST_MS, type GespeicherterAnruf, type UebersetzbarerAnruf } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.js";
import { fehlerText } from "../utils/eingang.ts";
import type { Laeufer, Verbindung } from "./typen.ts";

const GELESEN = z.array(z.object({ id: z.string().nullable(), offen_anzahl: z.number() }).passthrough());
const MARKIERT = z.array(z.object({ id: z.string() }));

type AnrufeUebersetzen = (anrufe: UebersetzbarerAnruf[]) => Promise<UebersetzbarerAnruf[]>;

interface Abhaengigkeiten {
  runner: Laeufer;
  schreiber: Laeufer;
  zeilenZuAnrufen: (anrufe: unknown[], segmente: unknown[], punkte: unknown[]) => GespeicherterAnruf[];
}

interface AbrufOptionen {
  limit: number;
  includeSeen: boolean;
  offeneTexte: (callId: string) => string[];
  uebersetzen?: AnrufeUebersetzen;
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

const OFFEN_BEDINGUNG = `tenant_id = $1 AND inbox_entry_at IS NOT NULL AND ($2 OR inbox_seen_at IS NULL)`;
const OFFENE_ZULETZT = `(NOT $2 AND auswertung IS NOT DISTINCT FROM '${AUSWERTUNG.OFFEN}')`;
const LESEN_SQL = `WITH wahl AS (SELECT * FROM call WHERE ${OFFEN_BEDINGUNG} ORDER BY ${OFFENE_ZULETZT}, started_at COLLATE "C", seq LIMIT $3)
  SELECT wahl.*, (SELECT count(*)::int FROM call WHERE ${OFFEN_BEDINGUNG}) AS offen_anzahl
  FROM (SELECT 1) AS anker LEFT JOIN wahl ON true ORDER BY ${OFFENE_ZULETZT}, wahl.started_at COLLATE "C", wahl.seq`;
const MARKIEREN_SQL = `UPDATE call SET inbox_seen_at = $1 WHERE tenant_id = $2 AND id = ANY($3) AND inbox_seen_at IS NULL RETURNING id`;
const FEHLER = "[pg] posteingang lesen fehlgeschlagen:";

const inAuswertung = (anruf: UebersetzbarerAnruf): boolean => anruf.auswertung === AUSWERTUNG.OFFEN;

const unveraendert: AnrufeUebersetzen = (anrufe) => Promise.resolve(anrufe);

function inboxEntryView(gespeichert: GespeicherterAnruf, uebersetzt: UebersetzbarerAnruf, offeneTexte: string[]) {
  const aufgaben = aufgabenWieSchritte(offeneTexte, gespeichert, uebersetzt);
  return {
    call_id: gespeichert.id,
    caller: gespeichert.from,
    started_at: gespeichert.startedAt,
    ...ergebnisAnsicht(uebersetzt),
    action_items: aufgaben,
    action_required: aufgaben.length > 0,
  };
}

export function macheAnrufePosteingangSql({ runner, schreiber, zeilenZuAnrufen }: Abhaengigkeiten): PosteingangAnrufe {
  const gemeldet = <T>(verbindung: Laeufer, arbeit: (client: Verbindung) => Promise<T>): Promise<T> =>
    verbindung.withClient(arbeit).catch((err: unknown) => {
      console.error(FEHLER, fehlerText(err));
      throw err;
    });
  const lesen = (tenantId: string, { includeSeen, limit }: { includeSeen: boolean; limit: number }) =>
    gemeldet(runner, (client) =>
      imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
        const alle = GELESEN.parse((await client.query(LESEN_SQL, [tenantId, includeSeen, limit])).rows);
        return { rows: alle.filter((zeile) => zeile.id), anzahl: alle[0]?.offen_anzahl ?? 0 };
      }));
  const markieren = (tenantId: string, ids: string[], atIso: string) =>
    gemeldet(schreiber, (client) =>
      imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () =>
        MARKIERT.parse((await client.query(MARKIEREN_SQL, [atIso, tenantId, ids])).rows).map((zeile) => zeile.id)));
  return {
    async abrufen(tenantId, { limit, includeSeen, offeneTexte, uebersetzen = unveraendert, uhr }) {
      const gelesen = await lesen(tenantId, { includeSeen, limit });
      const anrufe = zeilenZuAnrufen(gelesen.rows, [], []);
      const uebersetzt = new Map((await uebersetzen(anrufe)).map((call) => [call.id, call]));
      const zuMarkieren = includeSeen ? [] : anrufe.filter((call) => !inAuswertung(call)).map((call) => call.id);
      const markiert = new Set(zuMarkieren.length > 0 ? await markieren(tenantId, zuMarkieren, uhr().toISOString()) : []);
      const entries = anrufe
        .filter((call) => includeSeen || inAuswertung(call) || markiert.has(call.id))
        .map((call) => inboxEntryView(call, uebersetzt.get(call.id) ?? call, offeneTexte(call.id)));
      return { entries, remaining: gelesen.anzahl - anrufe.length, marked: markiert.size };
    },
  };
}
