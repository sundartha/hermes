import type { Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

export interface BestelltesPaket {
  rechnung: string;
  auftrag: string;
  paket: string;
  minuten: number;
  preisCents: number;
  bestelltAt: Date;
  bezahltAt: Date | null;
  storniertAt: Date | null;
}

export type NeuesPaket = Omit<BestelltesPaket, "bezahltAt" | "storniertAt"> & { zustimmungWortlaut: string };

interface Zeile {
  tenant_id: string;
  rechnung: string;
  auftrag: string;
  paket: string;
  minuten: number;
  preis_cents: number;
  bestellt_at: Date;
  bezahlt_at: Date | null;
  storniert_at: Date | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Client, verwerfen: Verwerfen) => Promise<T>) => Promise<T> };
  schreiber: Abhaengigkeiten["runner"];
}

export interface MinutenpaketSpeicher {
  minutenpaketAnlegen: (tenantId: string, paket: NeuesPaket) => Promise<void>;
  minutenpaketZumAuftrag: (tenantId: string, auftrag: string) => Promise<BestelltesPaket | null>;
  offeneMinutenpakete: (tenantId: string) => Promise<BestelltesPaket[]>;
  kundenMitOffenemMinutenpaket: () => Promise<string[]>;
  minutenpaketGutschreiben: (tenantId: string, rechnung: string, jetzt: Date) => Promise<boolean>;
  minutenpaketStornieren: (tenantId: string, rechnung: string, jetzt: Date) => Promise<void>;
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
}

const SPALTEN = "rechnung, auftrag, paket, minuten, preis_cents, bestellt_at, bezahlt_at, storniert_at";
const ANLEGEN_SQL = `INSERT INTO minutenpaket (rechnung, tenant_id, auftrag, paket, minuten, preis_cents, bestellt_at, zustimmung_wortlaut)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;
const ZUM_AUFTRAG_SQL = `SELECT ${SPALTEN} FROM minutenpaket WHERE tenant_id = $1 AND auftrag = $2`;
const OFFENE_SQL = `SELECT ${SPALTEN} FROM minutenpaket
  WHERE tenant_id = $1 AND bezahlt_at IS NULL AND storniert_at IS NULL ORDER BY bestellt_at`;
const KUNDEN_MIT_OFFENEM_SQL = `SELECT DISTINCT tenant_id FROM minutenpaket
  WHERE bezahlt_at IS NULL AND storniert_at IS NULL ORDER BY tenant_id`;
const GUTSCHREIBEN_SQL = `UPDATE minutenpaket SET bezahlt_at = $3, storniert_at = NULL
  WHERE tenant_id = $1 AND rechnung = $2 AND bezahlt_at IS NULL RETURNING ${SPALTEN}`;
const STORNIEREN_SQL = `UPDATE minutenpaket SET storniert_at = $3
  WHERE tenant_id = $1 AND rechnung = $2 AND bezahlt_at IS NULL AND storniert_at IS NULL`;
const ZUSATZ_SQL = `SELECT COALESCE(SUM(minuten), 0)::int AS minuten FROM minutenpaket
  WHERE tenant_id = $1 AND bezahlt_at >= $2::timestamptz`;

type InTransaktion = <T>(client: Client, tenantId: string, arbeit: () => Promise<T>) => Promise<T>;
const inTransaktion: InTransaktion = inMandantTransaktion;

const alsPaket = (zeile: Zeile): BestelltesPaket => ({
  rechnung: zeile.rechnung,
  auftrag: zeile.auftrag,
  paket: zeile.paket,
  minuten: zeile.minuten,
  preisCents: zeile.preis_cents,
  bestelltAt: zeile.bestellt_at,
  bezahltAt: zeile.bezahlt_at,
  storniertAt: zeile.storniert_at,
});

export function macheMinutenpaketSql({ runner, schreiber }: Abhaengigkeiten): MinutenpaketSpeicher {
  const frage = (weg: Abhaengigkeiten["runner"], sql: string, [tenantId, ...werte]: [string, ...unknown[]]) =>
    weg.withClient((client) =>
      inTransaktion(client, tenantId, async () => (await client.query(sql, [tenantId, ...werte])).rows),
    );
  return {
    async minutenpaketAnlegen(tenantId, { rechnung, auftrag, paket, minuten, preisCents, bestelltAt, zustimmungWortlaut }) {
      const werte = [rechnung, tenantId, auftrag, paket, minuten, preisCents, bestelltAt, zustimmungWortlaut];
      await schreiber.withClient((client) => inTransaktion(client, tenantId, () => client.query(ANLEGEN_SQL, werte)));
    },
    async minutenpaketZumAuftrag(tenantId, auftrag) {
      const [zeile] = await frage(runner, ZUM_AUFTRAG_SQL, [tenantId, auftrag]);
      return zeile ? alsPaket(zeile) : null;
    },
    offeneMinutenpakete: async (tenantId) => (await frage(runner, OFFENE_SQL, [tenantId])).map(alsPaket),
    kundenMitOffenemMinutenpaket: async () =>
      (await liesUeberAlleKunden(runner, KUNDEN_MIT_OFFENEM_SQL)).map(({ tenant_id: tenantId }) => tenantId),
    minutenpaketGutschreiben: async (tenantId, rechnung, jetzt) =>
      (await frage(schreiber, GUTSCHREIBEN_SQL, [tenantId, rechnung, jetzt])).length > 0,
    async minutenpaketStornieren(tenantId, rechnung, jetzt) {
      await frage(schreiber, STORNIEREN_SQL, [tenantId, rechnung, jetzt]);
    },
    async zusatzminuten(tenantId, abIso) {
      const [zeile] = await frage(runner, ZUSATZ_SQL, [tenantId, abIso]);
      return zeile?.minuten ?? 0;
    },
  };
}
