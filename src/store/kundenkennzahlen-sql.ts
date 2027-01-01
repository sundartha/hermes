import { z } from "zod";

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
  USAGE_EVENT_KIND,
  type Erreicht,
} from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_SECOND, fehlerText, jetztDatum, monthStart } from "../utils/eingang.ts";
import { LEBENDE_SQL } from "./instanz-besitz.js";
import {
  ANDERE,
  ZAEHLBEGINN,
  geschuetzteGruppen,
  istReif,
  offeneMonate,
  offeneWochen,
  utcTag,
  type Zeitraum,
  type Zeitraumlage,
} from "./kundenkennzahlen.ts";
import { ANZAHL_RUECKFRAGEN } from "./tagessummen-sql.ts";
import { ABGEBROCHEN, SONSTIGE } from "./tagessummen.ts";
import type { macheLaufendeVerbindung } from "./verbindung.ts";

const EXPORT_FRIST_MS = 2000;
const EXPORT_WOCHEN = 12;
const EXPORT_STARTMONATE = 6;
const MENSCH: Erreicht = "person";
const MAILBOX: Erreicht = "mailbox";
const NIEMAND: Erreicht = "nobody";

const BEGINN = `$1::text`;
const ENDE = `$2::text`;
const BEGINN_ZEITPUNKT = `${BEGINN}::timestamptz`;
const ENDE_ZEITPUNKT = `${ENDE}::timestamptz`;
const alsAnrufzeit = (zeitpunkt: string): string => `to_char((${zeitpunkt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const ANRUFE_IM_ZEITRAUM = `call WHERE started_at >= ${BEGINN} COLLATE "C" AND started_at < ${ENDE} COLLATE "C"
  AND tenant_id <> '${BOOTSTRAP_TENANT_ID}' AND NOT diagnostic`;

const MIT_ERGEBNIS = `summary <> '' AND (
  (direction = 'outbound' AND result->>'reached' = '${MENSCH}') OR (direction = 'inbound' AND answered_at IS NOT NULL))`;

const OFFENE_ANRUFE_SQL = `SELECT count(*)::int AS anzahl FROM ${ANRUFE_IM_ZEITRAUM}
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

const ERSTES_ABO_JE_KUNDE = `SELECT kunde, min(beginn) AS beginn FROM (${ABOS}) abos GROUP BY kunde`;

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
  LEFT JOIN (SELECT DISTINCT tenant_id AS kunde FROM ${ANRUFE_IM_ZEITRAUM} AND ${MIT_ERGEBNIS}) erfolgreich USING (kunde)`;

const HAEUFIGKEIT_SQL = `WITH anrufe AS (
    SELECT tenant_id AS kunde, 'richtung' AS merkmal, direction AS auspraegung, ${MIT_ERGEBNIS} AS mit_ergebnis FROM ${ANRUFE_IM_ZEITRAUM}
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
    FROM ${ANRUFE_IM_ZEITRAUM} AND direction = 'outbound'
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
  FROM (SELECT tenant_id, to_e164, ended_at FROM ${ANRUFE_IM_ZEITRAUM} AND direction = 'outbound' AND ${MIT_ERGEBNIS}) erster`;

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
    FROM ${ANRUFE_IM_ZEITRAUM}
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
const NEUE_KUNDEN = `SELECT kunde, beginn, beginn + interval '${String((START_TAGE * MS_PER_DAY) / MS_PER_HOUR)} hours' AS frist
  FROM (${ERSTES_ABO_JE_KUNDE}) erstes
  WHERE beginn >= ${BEGINN_ZEITPUNKT} AND beginn < ${ENDE_ZEITPUNKT}`;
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
          AND number.provider_number_id IS NOT NULL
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

const BLEIBEN = "bleiben";
const STARTMONAT = "startmonat";
const BLEIBEN_SQL = `WITH kunden AS (
    SELECT kunde, '${STARTMONAT}' AS merkmal, to_char(beginn AT TIME ZONE 'UTC', 'YYYY-MM') AS auspraegung, EXISTS (
      SELECT 1 FROM usage_event
      WHERE tenant_id = erstes.kunde AND kind = '${USAGE_EVENT_KIND.VOICE_MINUTE}'
        AND occurred_at >= ${BEGINN} COLLATE "C" AND occurred_at < ${ENDE} COLLATE "C"
    ) AS telefoniert_noch
    FROM (${ERSTES_ABO_JE_KUNDE}) erstes
    WHERE beginn >= '${monthStart(ZAEHLBEGINN).toISOString()}'::timestamptz AND beginn < ${BEGINN_ZEITPUNKT}
  )
  SELECT 'gesamt' AS merkmal, 'gesamt' AS auspraegung,
    count(*) FILTER (WHERE telefoniert_noch)::int AS zaehler, count(*)::int AS nenner
  FROM kunden
  UNION ALL
  SELECT merkmal, gruppe, count(*) FILTER (WHERE telefoniert_noch)::int, count(*)::int
  FROM (${geschuetzteGruppen("SELECT * FROM kunden")}) geschuetzt
  GROUP BY merkmal, gruppe`;

interface Kennzahl {
  name: string;
  sql: string;
  offeneZeitraeume?: (lage: Zeitraumlage) => Zeitraum[];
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
  { name: BLEIBEN, sql: BLEIBEN_SQL, offeneZeitraeume: offeneMonate },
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

const FUER_EXPORT_SQL = `WITH wochen AS (
    SELECT *, dense_rank() OVER (PARTITION BY kennzahl ORDER BY zeitraum DESC) AS rang
    FROM kundenkennzahl WHERE kennzahl <> '${BLEIBEN}'
  ), startmonate AS (
    SELECT *, dense_rank() OVER (ORDER BY auspraegung DESC) AS rang
    FROM kundenkennzahl WHERE kennzahl = '${BLEIBEN}' AND merkmal = '${STARTMONAT}' AND auspraegung <> '${ANDERE}'
  )
  SELECT zeitraum::text AS zeitraum, kennzahl, merkmal, auspraegung, zaehler::float8 AS zaehler, nenner::float8 AS nenner
  FROM (
    SELECT * FROM wochen WHERE rang <= $3 AND (merkmal = 'gesamt' OR rang = 1)
    UNION ALL
    SELECT * FROM startmonate WHERE rang <= $4
  ) auswahl
  WHERE nenner > 0 AND $2 = (SELECT min(kennung) FROM (${LEBENDE_SQL}) lebende)`;

const OFFENE_ANRUFE = z.array(z.object({ anzahl: z.number() }));
const SUMME = z.object({ merkmal: z.string(), auspraegung: z.string(), zaehler: z.number(), nenner: z.number() });
const SUMMEN = z.array(SUMME);
const FESTGEHALTENE = z.array(z.object({ kennzahl: z.string(), zeitraum: z.string() }));
const KUNDENKENNZAHLEN = z.array(SUMME.extend({ zeitraum: z.string(), kennzahl: z.string() }));

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;

export interface Kundenkennzahlen {
  kundenkennzahlen: () => Promise<z.infer<typeof KUNDENKENNZAHLEN>>;
  kundenkennzahlenFesthalten: () => Promise<void>;
}

interface Angaben {
  eigeneKennung: () => Promise<string>;
  aufbewahrungTage: number;
}

const grenzen = ({ beginn, ende }: Zeitraum): string[] => [beginn.toISOString(), ende.toISOString()];

async function zaehleOffeneAnrufe(runner: Laeufer, zeitraum: Zeitraum): Promise<number> {
  const [zeile] = OFFENE_ANRUFE.parse(await liesUeberAlleKunden(runner, OFFENE_ANRUFE_SQL, { werte: grenzen(zeitraum) }));
  if (!zeile) throw new Error("Die Abfrage der offenen Anrufe lieferte keine Zeile");
  return zeile.anzahl;
}

async function halteFest(runner: Laeufer, zeitraum: Zeitraum, { name, sql }: Kennzahl): Promise<void> {
  const summen = SUMMEN.parse(await liesUeberAlleKunden(runner, sql, { werte: grenzen(zeitraum) }));
  await runner.withClient((client) => client.query(FESTHALTEN_SQL, [utcTag(zeitraum.beginn), name, JSON.stringify(summen)]));
}

async function halteFestWennReif(runner: Laeufer, zeitraum: Zeitraum, { kennzahl, jetzt }: { kennzahl: Kennzahl; jetzt: Date }): Promise<void> {
  const { anrufeBisTageNachEnde = 0, fruehestensNachStunden } = kennzahl;
  const ende = new Date(zeitraum.ende.getTime() + anrufeBisTageNachEnde * MS_PER_DAY);
  const offeneAnrufe = await zaehleOffeneAnrufe(runner, { beginn: zeitraum.beginn, ende });
  if (istReif({ ende, jetzt, offeneAnrufe, fruehestensNachStunden })) await halteFest(runner, zeitraum, kennzahl);
}

async function festhalten(runner: Laeufer, aufbewahrungTage: number): Promise<void> {
  const jetzt = jetztDatum();
  const festgehalten = FESTGEHALTENE.parse(await liesUeberAlleKunden(runner, FESTGEHALTEN_SQL));
  const gescheitert: string[] = [];
  for (const kennzahl of KENNZAHLEN) {
    const erledigt = festgehalten.filter((zeile) => zeile.kennzahl === kennzahl.name).map((zeile) => zeile.zeitraum);
    const { offeneZeitraeume = offeneWochen } = kennzahl;
    for (const zeitraum of offeneZeitraeume({ zaehlbeginn: ZAEHLBEGINN, jetzt, aufbewahrungTage, erledigt })) {
      await halteFestWennReif(runner, zeitraum, { kennzahl, jetzt }).catch((fehler: unknown) =>
        gescheitert.push(`${kennzahl.name} ab ${utcTag(zeitraum.beginn)}: ${fehlerText(fehler)}`),
      );
    }
  }
  if (gescheitert.length > 0) throw new Error(gescheitert.join("; "));
}

export const macheKundenkennzahlen = (runner: Laeufer, { eigeneKennung, aufbewahrungTage }: Angaben): Kundenkennzahlen => ({
  kundenkennzahlen: async () => {
    const werte = [LEBENSZEICHEN_FRIST_S, await eigeneKennung(), EXPORT_WOCHEN, EXPORT_STARTMONATE];
    return KUNDENKENNZAHLEN.parse(await liesUeberAlleKunden(runner, FUER_EXPORT_SQL, { werte, fristMs: EXPORT_FRIST_MS }));
  },
  kundenkennzahlenFesthalten: () => festhalten(runner, aufbewahrungTage),
});
