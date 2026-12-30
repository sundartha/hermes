import {
  ANRUF_AKTIV,
  AUSWERTUNG,
  BOOTSTRAP_TENANT_ID,
  CANCELED,
  DEFAULT_TIMEZONE,
  ELEVENLABS_HOECHSTDAUER_S,
  FAILURE_REASON_BASE_TOKENS,
  GRUENDE_NACH_ABHEBEN,
  KUNDENZUSTAND,
  LEBENSZEICHEN_FRIST_S,
  NUMBER_STATUS,
  type Erreicht,
} from "../begriffe/eingang.ts";
import { liesUeberAlleKunden, type Leser } from "../db/ueber-alle-kunden.ts";
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_SECOND, fehlerText, jetztDatum } from "../utils/eingang.ts";
import { LEBENDE_SQL } from "./instanz-besitz.js";
import { ZAEHLBEGINN, geschuetzteGruppen, istReif, offeneWochen, utcTag, type Woche } from "./kundenkennzahlen.ts";
import { ANZAHL_RUECKFRAGEN } from "./tagessummen-sql.ts";
import { ABGEBROCHEN, SONSTIGE } from "./tagessummen.ts";

const EXPORT_FRIST_MS = 2000;
const EXPORT_WOCHEN = 12;
const MENSCH: Erreicht = "person";
const MAILBOX: Erreicht = "mailbox";
const NIEMAND: Erreicht = "nobody";

const BEGINN = `$1::text`;
const ENDE = `$2::text`;
const BEGINN_ZEITPUNKT = `${BEGINN}::timestamptz`;
const ENDE_ZEITPUNKT = `${ENDE}::timestamptz`;
const alsAnrufzeit = (zeitpunkt: string): string => `to_char((${zeitpunkt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const ANRUFE_DER_WOCHE = `call WHERE started_at >= ${BEGINN} COLLATE "C" AND started_at < ${ENDE} COLLATE "C"
  AND tenant_id <> '${BOOTSTRAP_TENANT_ID}' AND NOT diagnostic`;

const MIT_ERGEBNIS = `summary <> '' AND (
  (direction = 'outbound' AND result->>'reached' = '${MENSCH}') OR (direction = 'inbound' AND answered_at IS NOT NULL))`;

const OFFENE_ANRUFE_SQL = `SELECT count(*)::int AS anzahl FROM ${ANRUFE_DER_WOCHE}
  AND (status = '${ANRUF_AKTIV}' OR auswertung = '${AUSWERTUNG.OFFEN}')`;

const ABOS_OHNE_VERTRAG = `SELECT kunde, abo, '-infinity'::timestamptz AS beginn FROM (
    SELECT tenant_id AS kunde, abo_kennung AS abo FROM kundenmail WHERE anlass = 'abo_ende'
    UNION
    SELECT id, stripe_subscription_id FROM tenant
    WHERE stripe_subscription_id IS NOT NULL AND abo_zustand IN ('${KUNDENZUSTAND.AKTIV}', '${KUNDENZUSTAND.ZAHLUNG_OFFEN}')
  ) bekannt
  WHERE NOT EXISTS (SELECT 1 FROM kundenmail vertrag WHERE vertrag.anlass = 'vertrag' AND vertrag.abo_kennung = bekannt.abo)`;

const ABOS = `SELECT kunde, abo, beginn FROM (
    SELECT tenant_id AS kunde, abo_kennung AS abo, freigegeben_at AS beginn FROM kundenmail WHERE anlass = 'vertrag'
    UNION ALL
    ${ABOS_OHNE_VERTRAG}
  ) alle
  WHERE kunde <> '${BOOTSTRAP_TENANT_ID}'`;

const JUENGSTES_ABO_JE_KUNDE = `SELECT DISTINCT ON (kunde) kunde, abo FROM (${ABOS}) abos
  WHERE beginn < ${ENDE_ZEITPUNKT}
  ORDER BY kunde, beginn DESC, abo`;

const ZAHLENDE_AM_ENDE = `SELECT kunde FROM (${JUENGSTES_ABO_JE_KUNDE}) juengstes
  WHERE NOT EXISTS (
    SELECT 1 FROM kundenmail schluss
    WHERE schluss.anlass = 'abo_ende' AND schluss.abo_kennung = juengstes.abo AND schluss.vertragsschluss_at < ${ENDE_ZEITPUNKT}
  )
  AND NOT EXISTS (
    SELECT 1 FROM tenant
    WHERE tenant.id = juengstes.kunde AND tenant.stripe_subscription_id = juengstes.abo AND tenant.abo_zustand = '${KUNDENZUSTAND.ZAHLUNG_OFFEN}'
      AND NOT EXISTS (
        SELECT 1 FROM kundenmail problem
        WHERE split_part(problem.anlass, ':', 1) = 'zahlungsproblem' AND problem.abo_kennung = juengstes.abo
          AND problem.angelegt_at >= ${ENDE_ZEITPUNKT}
      )
  )`;

const KUNDEN_MIT_ERGEBNIS_SQL = `SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(erfolgreich.kunde)::int AS zaehler, count(*)::int AS nenner
  FROM (${ZAHLENDE_AM_ENDE}) zahlend
  LEFT JOIN (SELECT DISTINCT tenant_id AS kunde FROM ${ANRUFE_DER_WOCHE} AND ${MIT_ERGEBNIS}) erfolgreich USING (kunde)`;

const HAEUFIGKEIT_SQL = `WITH anrufe AS (
    SELECT tenant_id AS kunde, 'richtung' AS merkmal, direction AS auspraegung, ${MIT_ERGEBNIS} AS mit_ergebnis FROM ${ANRUFE_DER_WOCHE}
  ), aktive AS (SELECT count(DISTINCT kunde)::int AS anzahl FROM anrufe)
  SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE mit_ergebnis)::int AS zaehler, (SELECT anzahl FROM aktive) AS nenner
  FROM anrufe
  UNION ALL
  SELECT merkmal, gruppe, count(*) FILTER (WHERE mit_ergebnis)::int, (SELECT anzahl FROM aktive)
  FROM (${geschuetzteGruppen("SELECT * FROM anrufe")}) geschuetzt
  GROUP BY merkmal, gruppe`;

const GESPEICHERTER_GRUND = `coalesce(nullif(split_part(failure_reason, ':', 1), ''), CASE WHEN status = '${ABGEBROCHEN}' THEN '${CANCELED}' END)`;
const gespeichertIst = (gruende: readonly string[]): string => `${GESPEICHERTER_GRUND} IN (${gruende.map((grund) => `'${grund}'`).join(", ")})`;

const GRUND_OHNE_ERGEBNIS = `CASE
    WHEN answered_at IS NULL THEN CASE WHEN ${gespeichertIst(FAILURE_REASON_BASE_TOKENS)} THEN ${GESPEICHERTER_GRUND} ELSE '${SONSTIGE}' END
    WHEN result->>'reached' = '${MAILBOX}' THEN 'mailbox'
    WHEN result->>'reached' = '${NIEMAND}' THEN 'niemand'
    WHEN ${gespeichertIst(GRUENDE_NACH_ABHEBEN)} THEN ${GESPEICHERTER_GRUND}
    WHEN coalesce(summary, '') = '' THEN 'ohne_zusammenfassung'
    ELSE 'unklar' END`;

const GELINGEN_SQL = `WITH auftraege AS (
    SELECT tenant_id AS kunde, 'grund' AS merkmal, ${GRUND_OHNE_ERGEBNIS} AS auspraegung, (${MIT_ERGEBNIS}) IS TRUE AS mit_ergebnis
    FROM ${ANRUFE_DER_WOCHE} AND direction = 'outbound'
  )
  SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE mit_ergebnis)::int AS zaehler, count(*)::int AS nenner
  FROM auftraege
  UNION ALL
  SELECT merkmal, gruppe, count(*)::int, (SELECT count(*)::int FROM auftraege)
  FROM (${geschuetzteGruppen("SELECT * FROM auftraege WHERE NOT mit_ergebnis")}) geschuetzt
  GROUP BY merkmal, gruppe`;

const NACHFASSEN_STUNDEN = 24;
const NACHFASSEN_FRUEHESTENS_NACH_STUNDEN = NACHFASSEN_STUNDEN + (ELEVENLABS_HOECHSTDAUER_S * MS_PER_SECOND) / MS_PER_HOUR;
const NACHFASSEN_BIS = alsAnrufzeit(`erster.ended_at::timestamptz + interval '${String(NACHFASSEN_STUNDEN)} hours'`);

const NACHFASSEN_SQL = `SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM call zweiter
      WHERE zweiter.tenant_id = erster.tenant_id AND zweiter.to_e164 = erster.to_e164
        AND zweiter.direction = 'outbound' AND NOT zweiter.diagnostic
        AND zweiter.started_at > erster.ended_at COLLATE "C" AND zweiter.started_at <= ${NACHFASSEN_BIS} COLLATE "C"
    ))::int AS zaehler, count(*)::int AS nenner
  FROM (SELECT tenant_id, to_e164, ended_at FROM ${ANRUFE_DER_WOCHE} AND direction = 'outbound' AND ${MIT_ERGEBNIS}) erster`;

const UNBEKANNT = "unbekannt";
const STUNDE_BEIM_KUNDEN = `to_char(started_at::timestamptz AT TIME ZONE coalesce(tenant.timezone, '${DEFAULT_TIMEZONE}'), 'HH24')`;
const ZIELLAND = `(
      SELECT land FROM telnyx_preis
      WHERE NOT genau AND zielvorwahl = ANY(ARRAY(
        SELECT left(ltrim(to_e164, '+'), laenge) FROM generate_series(1, length(ltrim(to_e164, '+'))) AS laenge
      ))
      ORDER BY length(zielvorwahl) DESC, land LIMIT 1
    )`;

const ANRUFE_SQL = `WITH anrufe AS (
    SELECT tenant_id, direction, language, started_at, to_e164, consults, (${MIT_ERGEBNIS}) IS TRUE AS mit_ergebnis
    FROM ${ANRUFE_DER_WOCHE}
  ), nach_merkmal AS (
    SELECT anrufe.tenant_id AS kunde, merkmal, auspraegung, mit_ergebnis
    FROM anrufe JOIN tenant ON tenant.id = anrufe.tenant_id
    CROSS JOIN LATERAL (VALUES
      ('richtung', direction),
      ('sprache', language),
      ('tarif', coalesce(tenant.stripe_plan_slug, '${UNBEKANNT}')),
      ('stunde', ${STUNDE_BEIM_KUNDEN}),
      ('rueckfragen', (${ANZAHL_RUECKFRAGEN})::text),
      ('zielland', CASE WHEN direction = 'outbound' THEN coalesce(${ZIELLAND}, '${UNBEKANNT}') END)
    ) AS aufteilung(merkmal, auspraegung)
    WHERE auspraegung IS NOT NULL
  )
  SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE mit_ergebnis)::int AS zaehler, count(*)::int AS nenner
  FROM anrufe
  UNION ALL
  SELECT merkmal, gruppe, count(*) FILTER (WHERE mit_ergebnis)::int, count(*)::int
  FROM (${geschuetzteGruppen("SELECT * FROM nach_merkmal")}) geschuetzt
  GROUP BY merkmal, gruppe`;

const START_TAGE = 7;
const NEUE_KUNDEN = `SELECT kunde, min(beginn) AS beginn, min(beginn) + interval '${String((START_TAGE * MS_PER_DAY) / MS_PER_HOUR)} hours' AS frist
  FROM (${ABOS}) abos
  GROUP BY kunde HAVING min(beginn) >= ${BEGINN_ZEITPUNKT} AND min(beginn) < ${ENDE_ZEITPUNKT}`;
const ANRUF_BEIM_START = `SELECT 1 FROM call
        WHERE tenant_id = neue.kunde AND NOT diagnostic
          AND started_at >= ${alsAnrufzeit("neue.beginn")} COLLATE "C" AND started_at < ${alsAnrufzeit("neue.frist")} COLLATE "C"`;

const START_SQL = `WITH start AS (
    SELECT kunde, 'stufe' AS merkmal, CASE
      WHEN EXISTS (${ANRUF_BEIM_START} AND ${MIT_ERGEBNIS}) THEN 'ergebnis'
      WHEN EXISTS (${ANRUF_BEIM_START} AND direction = 'outbound') THEN 'erster_auftrag'
      WHEN EXISTS (
        SELECT 1 FROM number
        WHERE number.tenant_id = neue.kunde AND number.created_at < neue.frist
          AND number.status NOT IN ('${NUMBER_STATUS.PROVISIONING}', '${NUMBER_STATUS.FAILED}')
      ) THEN 'nummer_aktiv'
      ELSE 'bezahlt' END AS auspraegung
    FROM (${NEUE_KUNDEN}) neue
  )
  SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE auspraegung = 'ergebnis')::int AS zaehler, count(*)::int AS nenner
  FROM start
  UNION ALL
  SELECT merkmal, gruppe, count(*)::int, (SELECT count(*)::int FROM start)
  FROM (${geschuetzteGruppen("SELECT * FROM start")}) geschuetzt
  GROUP BY merkmal, gruppe`;

interface Kennzahl {
  name: string;
  sql: string;
  anrufeBisTageNachEnde?: number;
  fruehestensNachStunden?: number;
}

const KENNZAHLEN: Kennzahl[] = [
  { name: "kunden_mit_ergebnis", sql: KUNDEN_MIT_ERGEBNIS_SQL },
  { name: "haeufigkeit", sql: HAEUFIGKEIT_SQL },
  { name: "gelingen", sql: GELINGEN_SQL },
  { name: "nachfassen", sql: NACHFASSEN_SQL, fruehestensNachStunden: NACHFASSEN_FRUEHESTENS_NACH_STUNDEN },
  { name: "anrufe", sql: ANRUFE_SQL },
  { name: "start", sql: START_SQL, anrufeBisTageNachEnde: START_TAGE, fruehestensNachStunden: 0 },
];

const FESTGEHALTEN_SQL = `SELECT kennzahl, zeitraum::text AS zeitraum FROM kundenkennzahl
  WHERE merkmal = 'gesamt' AND auspraegung = 'gesamt'`;

const FESTHALTEN_SQL = `WITH zeilen AS (
    SELECT merkmal, auspraegung, zaehler, nenner
    FROM jsonb_to_recordset($3::jsonb) AS zeile(merkmal text, auspraegung text, zaehler bigint, nenner bigint)
  ), gesamt AS (
    INSERT INTO kundenkennzahl (zeitraum, kennzahl, merkmal, auspraegung, zaehler, nenner)
    SELECT $1::date, $2, merkmal, auspraegung, zaehler, nenner FROM zeilen WHERE merkmal = 'gesamt'
    ON CONFLICT DO NOTHING RETURNING zeitraum
  )
  INSERT INTO kundenkennzahl (zeitraum, kennzahl, merkmal, auspraegung, zaehler, nenner)
  SELECT gesamt.zeitraum, $2, merkmal, auspraegung, zaehler, nenner FROM zeilen CROSS JOIN gesamt WHERE merkmal <> 'gesamt'`;

const FUER_EXPORT_SQL = `SELECT zeitraum::text AS zeitraum, kennzahl, merkmal, auspraegung, zaehler::float8 AS zaehler, nenner::float8 AS nenner
  FROM (SELECT *, dense_rank() OVER (PARTITION BY kennzahl ORDER BY zeitraum DESC) AS rang FROM kundenkennzahl) festgehalten
  WHERE nenner > 0 AND rang <= $3 AND (merkmal = 'gesamt' OR rang = 1)
    AND $2 = (SELECT min(kennung) FROM (${LEBENDE_SQL}) lebende)`;

interface Summe {
  merkmal: string;
  auspraegung: string;
  zaehler: number;
  nenner: number;
}

export interface Kundenkennzahl extends Summe {
  zeitraum: string;
  kennzahl: string;
}

interface Laeufer {
  withClient: <T, Zeile>(arbeit: (client: Leser<Zeile>) => Promise<T>) => Promise<T>;
}

export interface Kundenkennzahlen {
  kundenkennzahlen: () => Promise<Kundenkennzahl[]>;
  kundenkennzahlenFesthalten: () => Promise<void>;
}

interface Angaben {
  kennung: string;
  aufbewahrungTage: number;
}

const grenzen = ({ beginn, ende }: Woche): string[] => [beginn.toISOString(), ende.toISOString()];

async function zaehleOffeneAnrufe(runner: Laeufer, woche: Woche): Promise<number> {
  const [zeile] = await liesUeberAlleKunden<{ anzahl: number }>(runner, OFFENE_ANRUFE_SQL, { werte: grenzen(woche) });
  if (!zeile) throw new Error("Die Abfrage der offenen Anrufe lieferte keine Zeile");
  return zeile.anzahl;
}

async function halteFest(runner: Laeufer, woche: Woche, { name, sql }: Kennzahl): Promise<void> {
  const summen = await liesUeberAlleKunden<Summe>(runner, sql, { werte: grenzen(woche) });
  await runner.withClient((client) => client.query(FESTHALTEN_SQL, [utcTag(woche.beginn), name, JSON.stringify(summen)]));
}

async function halteFestWennReif(runner: Laeufer, woche: Woche, { kennzahl, jetzt }: { kennzahl: Kennzahl; jetzt: Date }): Promise<void> {
  const { anrufeBisTageNachEnde = 0, fruehestensNachStunden } = kennzahl;
  const ende = new Date(woche.ende.getTime() + anrufeBisTageNachEnde * MS_PER_DAY);
  const offeneAnrufe = await zaehleOffeneAnrufe(runner, { beginn: woche.beginn, ende });
  if (istReif({ ende, jetzt, offeneAnrufe, fruehestensNachStunden })) await halteFest(runner, woche, kennzahl);
}

async function festhalten(runner: Laeufer, aufbewahrungTage: number): Promise<void> {
  const jetzt = jetztDatum();
  const festgehalten = await liesUeberAlleKunden<{ kennzahl: string; zeitraum: string }>(runner, FESTGEHALTEN_SQL);
  const gescheitert: string[] = [];
  for (const kennzahl of KENNZAHLEN) {
    const erledigt = festgehalten.filter((zeile) => zeile.kennzahl === kennzahl.name).map(({ zeitraum }) => zeitraum);
    for (const woche of offeneWochen({ zaehlbeginn: ZAEHLBEGINN, jetzt, aufbewahrungTage, erledigt })) {
      await halteFestWennReif(runner, woche, { kennzahl, jetzt }).catch((fehler: unknown) =>
        gescheitert.push(`${kennzahl.name} ab ${utcTag(woche.beginn)}: ${fehlerText(fehler)}`),
      );
    }
  }
  if (gescheitert.length > 0) throw new Error(gescheitert.join("; "));
}

export const macheKundenkennzahlen = (runner: Laeufer, { kennung, aufbewahrungTage }: Angaben): Kundenkennzahlen => ({
  kundenkennzahlen: () =>
    liesUeberAlleKunden<Kundenkennzahl>(runner, FUER_EXPORT_SQL, { werte: [LEBENSZEICHEN_FRIST_S, kennung, EXPORT_WOCHEN], fristMs: EXPORT_FRIST_MS }),
  kundenkennzahlenFesthalten: () => festhalten(runner, aufbewahrungTage),
});
