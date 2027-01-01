import { z } from "zod";

import { NUTZUNG_DB_FRIST_MS, type BestelltesPaket, type MinutenpaketSpeicher } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { DATENBANKZAHL } from "../utils/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

type Laeufer = Runner<[client: Verbindung]>;

interface Abhaengigkeiten {
  runner: Laeufer;
  schreiber: Laeufer;
}

const PAKETE = z.array(
  z.object({
    rechnung: z.string(),
    auftrag: z.string(),
    paket: z.string(),
    minuten: DATENBANKZAHL,
    preis_cents: DATENBANKZAHL,
    sprache: z.enum(["de", "en"]),
    bestellt_at: z.date(),
    bezahlt_at: z.date().nullable(),
    storniert_at: z.date().nullable(),
  }),
);
const KUNDEN = z.array(z.object({ tenant_id: z.string() }));
const ZUSATZ = z.tuple([z.object({ minuten: DATENBANKZAHL })]);

const SPALTEN = "rechnung, auftrag, paket, minuten, preis_cents, sprache, bestellt_at, bezahlt_at, storniert_at";
const ANLEGEN_SQL = `INSERT INTO minutenpaket (rechnung, tenant_id, auftrag, paket, minuten, preis_cents, sprache, bestellt_at, zustimmung_wortlaut)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
const ZUM_AUFTRAG_SQL = `SELECT ${SPALTEN} FROM minutenpaket WHERE tenant_id = $1 AND auftrag = $2`;
const OFFENE_SQL = `SELECT ${SPALTEN} FROM minutenpaket
  WHERE tenant_id = $1 AND bezahlt_at IS NULL AND storniert_at IS NULL ORDER BY bestellt_at`;
const KUNDEN_MIT_OFFENEM_SQL = "SELECT id AS tenant_id FROM tenant WHERE minutenpaket_offen ORDER BY id";
const OFFEN_VERMERKEN_SQL = `UPDATE tenant SET minutenpaket_offen = EXISTS (
  SELECT 1 FROM minutenpaket WHERE tenant_id = $1 AND bezahlt_at IS NULL AND storniert_at IS NULL) WHERE id = $1`;
const GUTSCHREIBEN_SQL = `UPDATE minutenpaket SET bezahlt_at = $3, storniert_at = NULL
  WHERE tenant_id = $1 AND rechnung = $2 AND bezahlt_at IS NULL RETURNING ${SPALTEN}`;
const STORNIEREN_SQL = `UPDATE minutenpaket SET storniert_at = $3
  WHERE tenant_id = $1 AND rechnung = $2 AND bezahlt_at IS NULL AND storniert_at IS NULL`;
const ZUSATZ_SQL = `SELECT (
  (SELECT COALESCE(SUM(minuten), 0) FROM minutenpaket WHERE tenant_id = $1 AND bezahlt_at >= $2::timestamptz)
  + (SELECT COALESCE(SUM(minuten), 0) FROM minutenpaket_rest WHERE tenant_id = $1 AND zeitraum_ab = $2::timestamptz))::int AS minuten`;
const REST_MITNEHMEN_SQL = `INSERT INTO minutenpaket_rest (tenant_id, zeitraum_ab, minuten)
  SELECT $1, $3::timestamptz, LEAST(gekauft.minuten, GREATEST(0, $4::int + gekauft.minuten - $5::int)) FROM (SELECT (
    (SELECT COALESCE(SUM(minuten), 0) FROM minutenpaket
      WHERE tenant_id = $1 AND bezahlt_at >= $2::timestamptz AND bezahlt_at < $3::timestamptz)
    + (SELECT COALESCE(SUM(minuten), 0) FROM minutenpaket_rest WHERE tenant_id = $1 AND zeitraum_ab = $2::timestamptz))::int AS minuten) AS gekauft
  WHERE gekauft.minuten > 0
  ON CONFLICT (tenant_id, zeitraum_ab) DO UPDATE SET minuten = excluded.minuten`;

const alsPaket = (zeile: z.infer<typeof PAKETE>[number]): BestelltesPaket => ({
  rechnung: zeile.rechnung,
  auftrag: zeile.auftrag,
  paket: zeile.paket,
  minuten: zeile.minuten,
  preisCents: zeile.preis_cents,
  sprache: zeile.sprache,
  bestelltAt: zeile.bestellt_at,
  bezahltAt: zeile.bezahlt_at,
  storniertAt: zeile.storniert_at,
});

export function macheMinutenpaketSql({ runner, schreiber }: Abhaengigkeiten): MinutenpaketSpeicher {
  const frage = (sql: string, [tenantId, ...werte]: [string, ...unknown[]]) =>
    runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => (await client.query(sql, [tenantId, ...werte])).rows),
    );
  const schreibe = (sql: string, tenantId: string, werte: unknown[]) =>
    schreiber.withClient((client) =>
      imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
        const { rows } = await client.query(sql, werte);
        await client.query(OFFEN_VERMERKEN_SQL, [tenantId]);
        return rows;
      }),
    );
  return {
    async minutenpaketAnlegen(tenantId, { rechnung, auftrag, paket, minuten, preisCents, sprache, bestelltAt, zustimmungWortlaut }) {
      const werte = [rechnung, tenantId, auftrag, paket, minuten, preisCents, sprache, bestelltAt, zustimmungWortlaut];
      await schreibe(ANLEGEN_SQL, tenantId, werte);
    },
    async minutenpaketZumAuftrag(tenantId, auftrag) {
      const [zeile] = PAKETE.parse(await frage(ZUM_AUFTRAG_SQL, [tenantId, auftrag]));
      return zeile ? alsPaket(zeile) : null;
    },
    offeneMinutenpakete: async (tenantId) => PAKETE.parse(await frage(OFFENE_SQL, [tenantId])).map(alsPaket),
    kundenMitOffenemMinutenpaket: async () =>
      KUNDEN.parse((await runner.withClient((client) => client.query(KUNDEN_MIT_OFFENEM_SQL))).rows).map(({ tenant_id: tenantId }) => tenantId),
    minutenpaketGutschreiben: async (tenantId, rechnung, jetzt) =>
      (await schreibe(GUTSCHREIBEN_SQL, tenantId, [tenantId, rechnung, jetzt])).length > 0,
    async minutenpaketStornieren(tenantId, rechnung, jetzt) {
      await schreibe(STORNIEREN_SQL, tenantId, [tenantId, rechnung, jetzt]);
    },
    async zusatzminuten(tenantId, abIso) {
      return ZUSATZ.parse(await frage(ZUSATZ_SQL, [tenantId, abIso]))[0].minuten;
    },
    async paketrestMitnehmen(tenantId, { altAbIso, neuAbIso, kontingent, verbraucht }) {
      await schreibe(REST_MITNEHMEN_SQL, tenantId, [tenantId, altAbIso, neuAbIso, kontingent, verbraucht]);
    },
  };
}
