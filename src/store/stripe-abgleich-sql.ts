import { STRIPE_EREIGNIS_ABFRAGE_FRIST_MS } from "../begriffe/eingang.ts";
import { inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";

const MELDEN_GRUND = "Stripe bekommt die Zusage erst, wenn die Meldung gespeichert ist";
const MELDEN_SQL = `INSERT INTO stripe_kunde_abgleich AS a (kunde, gemeldet_am) VALUES ($1, clock_timestamp())
  ON CONFLICT (kunde) DO UPDATE SET gemeldet_am = greatest(a.gemeldet_am, clock_timestamp()), naechster_versuch_am = NULL
  RETURNING gemeldet_am::text AS zeit`;
const UHR_SQL = "SELECT clock_timestamp()::text AS zeit";
const ERGEBNIS_SEIT_SQL = "SELECT ergebnis FROM stripe_kunde_abgleich WHERE kunde = $1 AND gelesen_am >= $2::timestamptz";
const ERLEDIGEN_SQL = `INSERT INTO stripe_kunde_abgleich AS a (kunde, gelesen_am, ergebnis) VALUES ($1, $2::timestamptz, $3::jsonb)
  ON CONFLICT (kunde) DO UPDATE SET gelesen_am = EXCLUDED.gelesen_am, ergebnis = EXCLUDED.ergebnis,
    versuche = 0, naechster_versuch_am = NULL, alarmiert_am = NULL
  WHERE a.gelesen_am IS NULL OR a.gelesen_am < EXCLUDED.gelesen_am`;
const OFFEN = "(gemeldet_am IS NOT NULL AND (gelesen_am IS NULL OR gelesen_am < gemeldet_am))";
const LAGE_SQL = `SELECT gemeldet_am::text AS zeit, ${OFFEN} AS offen, ergebnis FROM stripe_kunde_abgleich WHERE kunde = $1`;
const FEHLVERSUCH_ZAEHLEN_SQL = `UPDATE stripe_kunde_abgleich SET versuche = versuche + 1 WHERE kunde = $1 AND ${OFFEN} RETURNING versuche::int AS versuche`;
const PAUSE_SETZEN_SQL = `UPDATE stripe_kunde_abgleich SET naechster_versuch_am = $3
  WHERE kunde = $1 AND gemeldet_am = $2::timestamptz AND ${OFFEN}`;
const FAELLIGE_SQL = `SELECT kunde FROM stripe_kunde_abgleich
  WHERE ${OFFEN} AND (naechster_versuch_am IS NULL OR naechster_versuch_am <= $1)
  ORDER BY gemeldet_am, kunde`;
const ZU_ALARMIEREN_SQL = `SELECT kunde, gemeldet_am::text AS zeit FROM stripe_kunde_abgleich
  WHERE ${OFFEN} AND versuche >= $1 AND alarmiert_am IS NULL
  ORDER BY gemeldet_am, kunde`;
const ALARM_VERMERKEN_SQL = `UPDATE stripe_kunde_abgleich SET alarmiert_am = $2 WHERE kunde = ANY($1::text[]) AND ${OFFEN}`;
const ERLEDIGTE_LOESCHEN_SQL = `DELETE FROM stripe_kunde_abgleich WHERE NOT ${OFFEN} AND gelesen_am < $1`;

interface Verbindung<Zeile> {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer<Zeile> {
  withClient: <T>(arbeit: (client: Verbindung<Zeile>) => Promise<T>) => Promise<T>;
}

interface StripeAbgleich<Ergebnis> {
  melde: (kunde: string) => Promise<string>;
  uhr: () => Promise<string>;
  ergebnisSeit: (kunde: string, zeit: string) => Promise<Ergebnis | null>;
  erledige: (kunde: string, gelesen: { gelesenAm: string; ergebnis?: Ergebnis }) => Promise<void>;
  lage: (kunde: string) => Promise<{ gemeldetAm: string; offen: boolean; ergebnis: Ergebnis | null } | null>;
  vermerkeFehlversuch: (kunde: string, versuch: { seit: string; naechster: (versuche: number) => Date }) => Promise<void>;
  faellige: (jetzt: Date) => Promise<string[]>;
  zuAlarmieren: (abVersuchen: number) => Promise<{ kunde: string; gemeldetAm: string }[]>;
  vermerkeAlarm: (kunden: string[], jetzt: Date) => Promise<void>;
  loescheErledigte: (vor: Date) => Promise<void>;
}

interface Antwort<Ergebnis> {
  kunde: string;
  versuche: number;
  offen: boolean;
  zeit: string;
  ergebnis: Ergebnis | null;
}

export function makeStripeAbgleich<Ergebnis>({ runner, schreiber }: Record<"runner" | "schreiber", Laeufer<Antwort<Ergebnis>>>): StripeAbgleich<Ergebnis> {
  const zeitpunkt = ({ rows }: { rows: Antwort<Ergebnis>[] }): string => {
    if (!rows[0]) throw new Error("stripe_kunde_abgleich: Datenbank nennt keinen Zeitpunkt");
    return rows[0].zeit;
  };
  return {
    melde: async (kunde) =>
      zeitpunkt(
        await schreiber.withClient((client) =>
          inEigenerTransaktion(client, { grund: MELDEN_GRUND, fristMs: STRIPE_EREIGNIS_ABFRAGE_FRIST_MS }, () => client.query(MELDEN_SQL, [kunde])),
        ),
      ),
    uhr: async () => zeitpunkt(await runner.withClient((client) => client.query(UHR_SQL))),
    async ergebnisSeit(kunde, zeit) {
      const { rows } = await runner.withClient((client) => client.query(ERGEBNIS_SEIT_SQL, [kunde, zeit]));
      return rows[0]?.ergebnis ?? null;
    },
    async erledige(kunde, { gelesenAm, ergebnis }) {
      const inhalt = ergebnis === undefined ? null : JSON.stringify(ergebnis);
      await schreiber.withClient((client) => client.query(ERLEDIGEN_SQL, [kunde, gelesenAm, inhalt]));
    },
    async lage(kunde) {
      const { rows } = await runner.withClient((client) => client.query(LAGE_SQL, [kunde]));
      const zeile = rows[0];
      return zeile ? { gemeldetAm: zeile.zeit, offen: zeile.offen, ergebnis: zeile.ergebnis } : null;
    },
    async vermerkeFehlversuch(kunde, { seit, naechster }) {
      await schreiber.withClient(async (client) => {
        const { rows } = await client.query(FEHLVERSUCH_ZAEHLEN_SQL, [kunde]);
        if (rows[0]) await client.query(PAUSE_SETZEN_SQL, [kunde, seit, naechster(rows[0].versuche)]);
      });
    },
    async faellige(jetzt) {
      const { rows } = await runner.withClient((client) => client.query(FAELLIGE_SQL, [jetzt]));
      return rows.map(({ kunde }) => kunde);
    },
    async zuAlarmieren(abVersuchen) {
      const { rows } = await runner.withClient((client) => client.query(ZU_ALARMIEREN_SQL, [abVersuchen]));
      return rows.map(({ kunde, zeit }) => ({ kunde, gemeldetAm: zeit }));
    },
    async vermerkeAlarm(kunden, jetzt) {
      await schreiber.withClient((client) => client.query(ALARM_VERMERKEN_SQL, [kunden, jetzt]));
    },
    async loescheErledigte(vor) {
      await schreiber.withClient((client) => client.query(ERLEDIGTE_LOESCHEN_SQL, [vor]));
    },
  };
}
