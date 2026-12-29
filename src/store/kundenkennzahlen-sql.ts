import { ANRUF_AKTIV, AUSWERTUNG, BOOTSTRAP_TENANT_ID, KUNDENZUSTAND, type Erreicht } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden, type Leser } from "../db/ueber-alle-kunden.ts";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";
import { istReif, letzteBeendeteWoche, type Woche } from "./kundenkennzahlen.ts";

const EXPORT_FRIST_MS = 2000;
const MENSCH: Erreicht = "person";

const BEGINN = `$1::text`;
const ENDE = `$2::text`;
const ENDE_ZEITPUNKT = `${ENDE}::timestamptz`;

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

const JUENGSTES_ABO_JE_KUNDE = `SELECT DISTINCT ON (kunde) kunde, abo FROM (
    SELECT tenant_id AS kunde, abo_kennung AS abo, freigegeben_at AS beginn FROM kundenmail WHERE anlass = 'vertrag'
    UNION ALL
    ${ABOS_OHNE_VERTRAG}
  ) abos
  WHERE beginn < ${ENDE_ZEITPUNKT} AND kunde <> '${BOOTSTRAP_TENANT_ID}'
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

const KENNZAHLEN = [{ name: "kunden_mit_ergebnis", sql: KUNDEN_MIT_ERGEBNIS_SQL }];

const FESTGEHALTEN_SQL = `SELECT kennzahl FROM kundenkennzahl
  WHERE zeitraum = $1::date AND merkmal = 'gesamt' AND auspraegung = 'gesamt'`;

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
  FROM kundenkennzahl WHERE nenner > 0`;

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

const utcTag = (zeitpunkt: Date): string => zeitpunkt.toISOString().slice(0, "JJJJ-MM-TT".length);

const grenzen = ({ beginn, ende }: Woche): string[] => [beginn.toISOString(), ende.toISOString()];

async function offeneKennzahlen(runner: Laeufer, woche: Woche): Promise<typeof KENNZAHLEN> {
  const zeilen = await liesUeberAlleKunden<{ kennzahl: string }>(runner, FESTGEHALTEN_SQL, { werte: [utcTag(woche.beginn)] });
  const festgehalten = new Set(zeilen.map(({ kennzahl }) => kennzahl));
  return KENNZAHLEN.filter(({ name }) => !festgehalten.has(name));
}

async function zaehleOffeneAnrufe(runner: Laeufer, woche: Woche): Promise<number> {
  const [zeile] = await liesUeberAlleKunden<{ anzahl: number }>(runner, OFFENE_ANRUFE_SQL, { werte: grenzen(woche) });
  if (!zeile) throw new Error("Die Abfrage der offenen Anrufe lieferte keine Zeile");
  return zeile.anzahl;
}

async function halteFest(runner: Laeufer, woche: Woche, { name, sql }: (typeof KENNZAHLEN)[number]): Promise<void> {
  const summen = await liesUeberAlleKunden<Summe>(runner, sql, { werte: grenzen(woche) });
  await runner.withClient((client) => client.query(FESTHALTEN_SQL, [utcTag(woche.beginn), name, JSON.stringify(summen)]));
}

async function festhalten(runner: Laeufer): Promise<void> {
  const jetzt = jetztDatum();
  const woche = letzteBeendeteWoche(jetzt);
  if (!woche) return;
  const offen = await offeneKennzahlen(runner, woche);
  if (offen.length === 0) return;
  if (!istReif({ ende: woche.ende, jetzt, offeneAnrufe: await zaehleOffeneAnrufe(runner, woche) })) return;
  const gescheitert: string[] = [];
  for (const kennzahl of offen) {
    await halteFest(runner, woche, kennzahl).catch((fehler: unknown) => gescheitert.push(`${kennzahl.name}: ${fehlerText(fehler)}`));
  }
  if (gescheitert.length > 0) throw new Error(gescheitert.join("; "));
}

export const macheKundenkennzahlen = (runner: Laeufer): Kundenkennzahlen => ({
  kundenkennzahlen: () => liesUeberAlleKunden<Kundenkennzahl>(runner, FUER_EXPORT_SQL, { fristMs: EXPORT_FRIST_MS }),
  kundenkennzahlenFesthalten: () => festhalten(runner),
});
