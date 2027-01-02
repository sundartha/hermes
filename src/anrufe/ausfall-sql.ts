import { z } from "zod";

import type { Ausfallmarker, Markerpruefung, Markerverwaltung } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, newIdImZustand as newId } from "../store/eingang.js";
import { fehlerText } from "../utils/eingang.ts";
import type { Laeufer, Verbindung } from "./fristen-sql.ts";
import type { AusfallAnruf } from "./outage-detection.ts";
import { anrufeImFenster, type Fenster } from "./ueber-alle-kunden.ts";

const GRUND = "Der Marker gilt für alle Instanzen und muss vor dem Versand stehen";
const FEHLER = "[pg] ausfall schreiben fehlgeschlagen:";
const SPALTEN = `id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at`;
const OFFEN_SQL = `SELECT ${SPALTEN} FROM outage_alert WHERE code = $1 AND closed_at IS NULL`;
const ALLE_OFFENEN_SQL = `SELECT ${SPALTEN} FROM outage_alert WHERE closed_at IS NULL ORDER BY first_seen_at`;
const RESERVIERT_SQL = `SELECT 1 FROM outage_alert WHERE code = $1 AND last_attempt_at = $2::timestamptz`;
const ANLEGEN_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels)
  VALUES ($1, $2, $3, $3, $4, $5, $6)
  ON CONFLICT (code) WHERE closed_at IS NULL DO NOTHING
  RETURNING id`;
const AKTUALISIEREN_SQL = `UPDATE outage_alert SET last_seen_at = $2, last_attempt_at = $3, reported_at = $4,
    delivered_channels = $5 WHERE id = $1`;
const SCHLIESSEN_SQL = `UPDATE outage_alert SET closed_at = $2 WHERE code = $1 AND closed_at IS NULL`;
const ZEITPUNKT = z.union([z.string(), z.date()]).nullable();
const ZEILEN = z.array(
  z.object({
    id: z.string(),
    code: z.string(),
    first_seen_at: ZEITPUNKT,
    last_seen_at: ZEITPUNKT,
    last_attempt_at: ZEITPUNKT,
    reported_at: ZEITPUNKT,
    delivered_channels: z.string().nullable(),
    closed_at: ZEITPUNKT,
  }),
);

interface Beanspruchung {
  sent?: boolean;
  channels?: string[];
}

interface Entscheidung<T> {
  ergebnis: T;
  claim: Beanspruchung | null;
}

type Entscheide<T> = (marker: Ausfallmarker | undefined) => Entscheidung<T>;

const iso = (wert: z.infer<typeof ZEITPUNKT>): string | null => (wert instanceof Date ? wert.toISOString() : wert);

const markerAus = (zeilen: unknown[]): Ausfallmarker[] =>
  ZEILEN.parse(zeilen).map((zeile) => ({
    id: zeile.id,
    code: zeile.code,
    firstSeenAt: iso(zeile.first_seen_at),
    lastSeenAt: iso(zeile.last_seen_at),
    lastAttemptAt: iso(zeile.last_attempt_at),
    reportedAt: iso(zeile.reported_at),
    deliveredChannels: zeile.delivered_channels,
    closedAt: iso(zeile.closed_at),
  }));

const KEIN_MARKER = { lastAttemptAt: null, reportedAt: null, deliveredChannels: null };

function werte(marker: Ausfallmarker | undefined, nowIso: string, { sent = false, channels = [] }: Beanspruchung): (string | null)[] {
  const alt = marker ?? KEIN_MARKER;
  const zugestellt = sent && channels.length > 0;
  return [
    sent ? nowIso : alt.lastAttemptAt,
    zugestellt ? nowIso : alt.reportedAt,
    zugestellt ? channels.join(",") : alt.deliveredChannels,
  ];
}

async function beanspruchen<T>(client: Verbindung, { code, nowMs, entscheide }: { code: string; nowMs: number; entscheide: Entscheide<T> }): Promise<T> {
  const nowIso = new Date(nowMs).toISOString();
  for (;;) {
    const [marker] = markerAus((await client.query(`${OFFEN_SQL} FOR UPDATE`, [code])).rows);
    const { ergebnis, claim } = entscheide(marker);
    if (!claim) return ergebnis;
    const gesetzt = werte(marker, nowIso, claim);
    if (marker) {
      await client.query(AKTUALISIEREN_SQL, [marker.id, nowIso, ...gesetzt]);
      return ergebnis;
    }
    const angelegt = await client.query(ANLEGEN_SQL, [newId("otg"), code, nowIso, ...gesetzt]);
    if (angelegt.rows.length > 0) return ergebnis;
  }
}

interface Urteilsauftrag<T> extends Fenster {
  bucket: string;
  beurteile: (eingabe: { calls: AusfallAnruf[]; marker: Ausfallmarker | undefined }) => T;
  istAlarm: (ergebnis: T) => boolean;
}

export interface Ausfallmarken extends Markerverwaltung {
  sendeplatzReserviert: (eingabe: { bucket: string; nowMs: number }) => Promise<boolean>;
  sendeplatzReservieren: (eingabe: { bucket: string; nowMs: number; frei: Markerpruefung }) => Promise<boolean>;
  anrufeImFenster: (fenster: Fenster) => Promise<AusfallAnruf[]>;
  urteilClaimen: <T>(auftrag: Urteilsauftrag<T>) => Promise<T>;
  alarmVersendet: (eingabe: { code: string; nowMs: number; channels: string[] }) => Promise<void>;
  notizClaimen: (eingabe: { code: string; nowMs: number }) => Promise<void>;
  markerSchliessen: (eingabe: { code: string; nowMs: number }) => Promise<void>;
  holdEskalationClaimen: (eingabe: { bucket: string; nowMs: number; frei?: Markerpruefung }) => Promise<boolean>;
  selbsttestClaimen: (eingabe: { bucket: string; nowMs: number; faellig: Markerpruefung }) => Promise<boolean>;
  offenerMarker: (eingabe: { code: string }) => Promise<Ausfallmarker | undefined>;
}

export function macheAusfallSql({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): Ausfallmarken {
  const inTransaktion = <T>(arbeit: (client: Verbindung) => Promise<T>): Promise<T> =>
    schreiber.withClient(async (client) => {
      try {
        return await inEigenerTransaktion(client, { grund: GRUND }, () => arbeit(client));
      } catch (fehler) {
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    });
  const claim = <T>(code: string, nowMs: number, entscheide: Entscheide<T>) =>
    inTransaktion((client) => beanspruchen(client, { code, nowMs, entscheide }));
  const bei = <T>(pruefe: (marker: Ausfallmarker | undefined) => T, sent: boolean): Entscheide<T> => (marker) => {
    const ergebnis = pruefe(marker);
    return { ergebnis, claim: ergebnis ? { sent } : null };
  };
  const lesen = (sql: string, parameter?: unknown[]) => runner.withClient((client) => client.query(sql, parameter));

  return {
    sendeplatzReserviert: async ({ bucket, nowMs }) => (await lesen(RESERVIERT_SQL, [bucket, new Date(nowMs).toISOString()])).rows.length > 0,
    sendeplatzReservieren: ({ bucket, nowMs, frei }) => claim(bucket, nowMs, bei(frei, true)),
    anrufeImFenster: (fenster) => anrufeImFenster(runner, fenster),
    urteilClaimen: async ({ bucket, nowMs, windowMs, beurteile, istAlarm }) => {
      const calls = await anrufeImFenster(runner, { nowMs, windowMs });
      return claim(bucket, nowMs, (marker) => {
        const ergebnis = beurteile({ calls, marker });
        return { ergebnis, claim: istAlarm(ergebnis) ? { sent: true } : null };
      });
    },
    alarmVersendet: ({ code, nowMs, channels }) => claim(code, nowMs, () => ({ ergebnis: undefined, claim: { sent: true, channels } })),
    notizClaimen: ({ code, nowMs }) => claim(code, nowMs, () => ({ ergebnis: undefined, claim: { sent: false } })),
    markerSchliessen: async ({ code, nowMs }) => {
      await inTransaktion((client) => client.query(SCHLIESSEN_SQL, [code, new Date(nowMs).toISOString()]));
    },
    holdEskalationClaimen: ({ bucket, nowMs, frei = (marker) => !marker }) => claim(bucket, nowMs, bei(frei, true)),
    selbsttestClaimen: ({ bucket, nowMs, faellig }) => claim(bucket, nowMs, bei(faellig, true)),
    beanspruchMarker: ({ code, nowMs, istFaellig }) => claim(code, nowMs, bei(istFaellig, false)),
    offeneMarkerSchliessen: ({ istZuSchliessen, nowMs }) =>
      inTransaktion(async (client) => {
        const offene = markerAus((await client.query(ALLE_OFFENEN_SQL)).rows);
        const codes = offene.map((marker) => marker.code).filter(istZuSchliessen);
        for (const code of codes) await client.query(SCHLIESSEN_SQL, [code, new Date(nowMs).toISOString()]);
        return codes.length;
      }),
    offenerMarker: async ({ code }) => markerAus((await lesen(OFFEN_SQL, [code])).rows)[0],
    offeneMarkerListe: async () => markerAus((await lesen(ALLE_OFFENEN_SQL)).rows),
  };
}
