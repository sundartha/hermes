import { z } from "zod";

import { GESPEICHERTES_ABGLEICH_ERGEBNIS, STRIPE_EREIGNIS_ABFRAGE_FRIST_MS, type StripeAbgleichSpeicher } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
import type { Runner } from "./schreibvorgaenge.ts";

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

const ZEITPUNKT = z.tuple([z.object({ zeit: z.string() })]);
const ERGEBNIS = GESPEICHERTES_ABGLEICH_ERGEBNIS.nullable();
const ERGEBNISSE = z.array(z.object({ ergebnis: ERGEBNIS }));
const LAGEN = z.array(
  z.discriminatedUnion("offen", [
    z.object({ offen: z.literal(true), zeit: z.string(), ergebnis: ERGEBNIS }),
    z.object({ offen: z.literal(false), zeit: z.string().nullable(), ergebnis: ERGEBNIS }),
  ]),
);
const FEHLVERSUCHE = z.array(z.object({ versuche: z.number() }));
const FAELLIGE = z.array(z.object({ kunde: z.string() }));
const ZU_ALARMIERENDE = z.array(z.object({ kunde: z.string(), zeit: z.string() }));

type Laeufer = Runner<[client: Verbindung]>;

const zeitpunkt = ({ rows }: { rows: unknown[] }): string => ZEITPUNKT.parse(rows)[0].zeit;

export function makeStripeAbgleich({ runner, schreiber }: Record<"runner" | "schreiber", Laeufer>): StripeAbgleichSpeicher {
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
      return ERGEBNISSE.parse(rows)[0]?.ergebnis ?? null;
    },
    async erledige(kunde, { gelesenAm, ergebnis }) {
      await schreiber.withClient((client) => client.query(ERLEDIGEN_SQL, [kunde, gelesenAm, JSON.stringify(ergebnis)]));
    },
    async lage(kunde) {
      const { rows } = await runner.withClient((client) => client.query(LAGE_SQL, [kunde]));
      const [zeile] = LAGEN.parse(rows);
      if (!zeile) return null;
      const { ergebnis } = zeile;
      return zeile.offen ? { gemeldetAm: zeile.zeit, offen: true, ergebnis } : { gemeldetAm: zeile.zeit, offen: false, ergebnis };
    },
    async vermerkeFehlversuch(kunde, { seit, naechster }) {
      await schreiber.withClient(async (client) => {
        const { rows } = await client.query(FEHLVERSUCH_ZAEHLEN_SQL, [kunde]);
        const [gezaehlt] = FEHLVERSUCHE.parse(rows);
        if (gezaehlt) await client.query(PAUSE_SETZEN_SQL, [kunde, seit, naechster(gezaehlt.versuche)]);
      });
    },
    async faellige(jetzt) {
      const { rows } = await runner.withClient((client) => client.query(FAELLIGE_SQL, [jetzt]));
      return FAELLIGE.parse(rows).map(({ kunde }) => kunde);
    },
    async zuAlarmieren(abVersuchen) {
      const { rows } = await runner.withClient((client) => client.query(ZU_ALARMIEREN_SQL, [abVersuchen]));
      return ZU_ALARMIERENDE.parse(rows).map(({ kunde, zeit }) => ({ kunde, gemeldetAm: zeit }));
    },
    async vermerkeAlarm(kunden, jetzt) {
      await schreiber.withClient((client) => client.query(ALARM_VERMERKEN_SQL, [kunden, jetzt]));
    },
    async loescheErledigte(vor) {
      await schreiber.withClient((client) => client.query(ERLEDIGTE_LOESCHEN_SQL, [vor]));
    },
  };
}
