import { newId } from "./zustand/grundlagen.js";
import { fehlerText } from "../utils/eingang.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.ts";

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
const ANRUFE_NAECHSTES_SQL = `SELECT CASE WHEN EXISTS (SELECT 1 FROM call) THEN '-infinity'::timestamptz END AS ab`;
const ANRUFE_IM_FENSTER_SQL = `SELECT tenant_id AS "tenantId", direction, ended_at AS "endedAt", answered_at AS "answeredAt",
    failure_reason AS "failureReason", cost_profile AS "costProfile", el_fallback_at AS "elFallbackAt",
    elevenlabs_conversation_id AS "elevenlabsConversationId"
  FROM call WHERE tenant_id = $1 AND ended_at >= $2 COLLATE "C" AND ended_at <= $3 COLLATE "C"`;

interface AnrufImFenster {
  tenantId: string;
  direction: string;
  endedAt: string;
  answeredAt: string | null;
  failureReason: string | null;
  costProfile: string | null;
  elFallbackAt: string | Date | null;
  elevenlabsConversationId: string | null;
}

interface Fenster {
  nowMs: number;
  windowMs: number;
}

interface Zeile {
  id: string;
  code: string;
  first_seen_at: string | Date | null;
  last_seen_at: string | Date | null;
  last_attempt_at: string | Date | null;
  reported_at: string | Date | null;
  delivered_channels: string | null;
  closed_at: string | Date | null;
}

interface Marker {
  id: string;
  code: string;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  lastAttemptAt: string | null;
  reportedAt: string | null;
  deliveredChannels: string | null;
  closedAt: string | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: (Zeile & AnrufImFenster & { tenant_id?: string })[] }>;
}

interface Beanspruchung {
  sent?: boolean;
  channels?: string[];
}

interface Entscheidung<T> {
  ergebnis?: T;
  claim: Beanspruchung | null;
}

type Pruefung = (marker: Marker | undefined) => boolean;

type Entscheide<T> = (marker: Marker | undefined) => Entscheidung<T>;

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T> };
  schreiber?: Abhaengigkeiten["runner"];
}

const iso = (wert: string | Date | null | undefined): string | null => (wert instanceof Date ? wert.toISOString() : (wert ?? null));

function alsMarker(zeile: Zeile): Marker {
  return {
    id: zeile.id,
    code: zeile.code,
    firstSeenAt: iso(zeile.first_seen_at),
    lastSeenAt: iso(zeile.last_seen_at),
    lastAttemptAt: iso(zeile.last_attempt_at),
    reportedAt: iso(zeile.reported_at),
    deliveredChannels: zeile.delivered_channels,
    closedAt: iso(zeile.closed_at),
  };
}

const KEIN_MARKER = { lastAttemptAt: null, reportedAt: null, deliveredChannels: null };

function werte(marker: Marker | undefined, nowIso: string, { sent = false, channels = [] }: Beanspruchung): (string | null)[] {
  const alt = marker ?? KEIN_MARKER;
  const zugestellt = sent && channels.length > 0;
  return [
    sent ? nowIso : alt.lastAttemptAt,
    zugestellt ? nowIso : alt.reportedAt,
    zugestellt ? channels.join(",") : alt.deliveredChannels,
  ];
}

async function beanspruchen<T>(client: Client, { code, nowMs, entscheide }: { code: string; nowMs: number; entscheide: Entscheide<T> }): Promise<T | undefined> {
  const nowIso = new Date(nowMs).toISOString();
  for (;;) {
    const { rows } = await client.query(`${OFFEN_SQL} FOR UPDATE`, [code]);
    const marker = rows[0] ? alsMarker(rows[0]) : undefined;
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
  beurteile: (eingabe: { calls: AnrufImFenster[]; marker: Marker | undefined }) => T;
  istAlarm: (ergebnis: T) => boolean;
}

interface AusfallSql {
  sendeplatzReserviert: (eingabe: { bucket: string; nowMs: number }) => Promise<boolean>;
  sendeplatzReservieren: (eingabe: { bucket: string; nowMs: number; frei: Pruefung }) => Promise<boolean | undefined>;
  anrufeImFenster: (fenster: Fenster) => Promise<AnrufImFenster[]>;
  urteilClaimen: <T>(auftrag: Urteilsauftrag<T>) => Promise<T | undefined>;
  alarmVersendet: (eingabe: { code: string; nowMs: number; channels: string[] }) => Promise<undefined>;
  notizClaimen: (eingabe: { code: string; nowMs: number }) => Promise<undefined>;
  markerSchliessen: (eingabe: { code: string; nowMs: number }) => Promise<void>;
  holdEskalationClaimen: (eingabe: { bucket: string; nowMs: number; frei?: Pruefung }) => Promise<boolean | undefined>;
  selbsttestClaimen: (eingabe: { bucket: string; nowMs: number; faellig: Pruefung }) => Promise<boolean | undefined>;
  beanspruchMarker: (eingabe: { code: string; nowMs: number; istFaellig: Pruefung }) => Promise<boolean | undefined>;
  offeneMarkerSchliessen: (eingabe: { istZuSchliessen: (code: string) => boolean; nowMs: number }) => Promise<number>;
  offenerMarker: (eingabe: { code: string }) => Promise<Marker | undefined>;
  offeneMarkerListe: () => Promise<Marker[]>;
}

export function macheAusfallSql({ runner, schreiber = runner }: Abhaengigkeiten): AusfallSql {
  const inTransaktion = <T>(arbeit: (client: Client) => Promise<T>): Promise<T> =>
    schreiber.withClient(async (client) => {
      await client.query("BEGIN");
      try {
        const ergebnis = await arbeit(client);
        await client.query("COMMIT");
        return ergebnis;
      } catch (fehler) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    });
  const claim = <T>(code: string, nowMs: number, entscheide: Entscheide<T>) =>
    inTransaktion((client) => beanspruchen(client, { code, nowMs, entscheide }));
  const bei = <T>(pruefe: (marker: Marker | undefined) => T, sent: boolean): Entscheide<T> => (marker) => {
    const ergebnis = pruefe(marker);
    return { ergebnis, claim: ergebnis ? { sent } : null };
  };
  const lesen = (sql: string, parameter?: unknown[]) => runner.withClient((client) => client.query(sql, parameter));
  const anrufeImFenster = async ({ nowMs, windowMs }: Fenster): Promise<AnrufImFenster[]> => {
    const grenzen = [nowMs - windowMs, nowMs + windowMs].map((ms) => new Date(ms).toISOString());
    const jeMandant = await jeMandantMitArbeit(runner, {
      art: "anrufe",
      bis: "infinity",
      arbeit: async (client, tenantId): Promise<AnrufImFenster[]> => (await client.query(ANRUFE_IM_FENSTER_SQL, [tenantId, ...grenzen])).rows,
      naechstesSql: ANRUFE_NAECHSTES_SQL,
    });
    return jeMandant.flat();
  };

  return {
    sendeplatzReserviert: async ({ bucket, nowMs }: { bucket: string; nowMs: number }) =>
      (await lesen(RESERVIERT_SQL, [bucket, new Date(nowMs).toISOString()])).rows.length > 0,
    sendeplatzReservieren: ({ bucket, nowMs, frei }: { bucket: string; nowMs: number; frei: Pruefung }) => claim(bucket, nowMs, bei(frei, true)),
    anrufeImFenster,
    urteilClaimen: async <T>({ bucket, nowMs, windowMs, beurteile, istAlarm }: Urteilsauftrag<T>) => {
      const calls = await anrufeImFenster({ nowMs, windowMs });
      return claim(bucket, nowMs, (marker) => {
        const ergebnis = beurteile({ calls, marker });
        return { ergebnis, claim: istAlarm(ergebnis) ? { sent: true } : null };
      });
    },
    alarmVersendet: ({ code, nowMs, channels }: { code: string; nowMs: number; channels: string[] }) => claim(code, nowMs, () => ({ claim: { sent: true, channels } })),
    notizClaimen: ({ code, nowMs }: { code: string; nowMs: number }) => claim(code, nowMs, () => ({ claim: { sent: false } })),
    markerSchliessen: async ({ code, nowMs }: { code: string; nowMs: number }) => {
      await inTransaktion((client) => client.query(SCHLIESSEN_SQL, [code, new Date(nowMs).toISOString()]));
    },
    holdEskalationClaimen: ({ bucket, nowMs, frei = (marker) => !marker }: { bucket: string; nowMs: number; frei?: Pruefung }) =>
      claim(bucket, nowMs, bei(frei, true)),
    selbsttestClaimen: ({ bucket, nowMs, faellig }: { bucket: string; nowMs: number; faellig: Pruefung }) => claim(bucket, nowMs, bei(faellig, true)),
    beanspruchMarker: ({ code, nowMs, istFaellig }: { code: string; nowMs: number; istFaellig: Pruefung }) => claim(code, nowMs, bei(istFaellig, false)),
    offeneMarkerSchliessen: ({ istZuSchliessen, nowMs }: { istZuSchliessen: (code: string) => boolean; nowMs: number }) =>
      inTransaktion(async (client) => {
        const { rows } = await client.query(ALLE_OFFENEN_SQL);
        const codes = rows.map((zeile) => zeile.code).filter(istZuSchliessen);
        for (const code of codes) await client.query(SCHLIESSEN_SQL, [code, new Date(nowMs).toISOString()]);
        return codes.length;
      }),
    offenerMarker: async ({ code }: { code: string }) => {
      const { rows } = await lesen(OFFEN_SQL, [code]);
      return rows[0] ? alsMarker(rows[0]) : undefined;
    },
    offeneMarkerListe: async () => (await lesen(ALLE_OFFENEN_SQL)).rows.map(alsMarker),
  };
}
