import { istKurzwahl, vorwahlenVon, waehlePreis, type Preiszeile } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, type Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { inPaketen } from "../utils/eingang.ts";

const PAKET_ZEILEN = 1000;
const GRUND = "Preisliste für alle Kunden, ganz oder gar nicht";

const SPERRE_SQL = `SELECT pg_try_advisory_xact_lock(hashtext('telnyx_preisliste')) AS erhalten`;
const STAND_SQL = `SELECT link, zeilen, geladen_am, geprueft_am FROM telnyx_preisliste`;
const PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau)
  SELECT land, zielvorwahl, herkunft, "mikroUsd", genau
  FROM jsonb_to_recordset($1::jsonb) AS preis(land text, zielvorwahl text, herkunft text[], "mikroUsd" bigint, genau boolean)`;
const PREISE_LOESCHEN_SQL = `DELETE FROM telnyx_preis`;
const STAND_SCHREIBEN_SQL = `INSERT INTO telnyx_preisliste (link, zeilen, geladen_am, geprueft_am) VALUES ($1, $2, $3, $3)
  ON CONFLICT (einzige) DO UPDATE
  SET link = EXCLUDED.link, zeilen = EXCLUDED.zeilen, geladen_am = EXCLUDED.geladen_am, geprueft_am = EXCLUDED.geprueft_am`;
const GEPRUEFT_SQL = `UPDATE telnyx_preisliste SET geprueft_am = $1`;
const HAT_PREISE_SQL = `SELECT 1 FROM telnyx_preis LIMIT 1`;
const KANDIDATEN_SQL = `SELECT land, zielvorwahl, herkunft, mikro_usd, genau FROM telnyx_preis WHERE zielvorwahl = ANY($1::text[])`;

interface Zeile extends Omit<Preiszeile, "mikroUsd"> {
  mikro_usd: string | number;
  erhalten: boolean;
  link: string;
  zeilen: string | number;
  geladen_am: string | Date;
  geprueft_am: string | Date;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client, verwerfen: Verwerfen) => Promise<T>) => Promise<T>;
}

export interface PreislisteStand {
  link: string;
  zeilen: number;
  geladenAm: string;
  geprueftAm: string;
}

interface Fassung {
  link: string;
  preiszeilen: AsyncIterable<Preiszeile>;
  bisherGeprueftAtMs: number | null;
  geprueftAtMs: number;
}

export interface Preisliste {
  stand: () => Promise<PreislisteStand | null>;
  hatPreise: () => Promise<boolean>;
  preisJeMinute: (nummern: { von: string; nach: string }) => Promise<number | null>;
  uebernimm: (fassung: Fassung) => Promise<void>;
}

async function liesStand(client: Client): Promise<PreislisteStand | null> {
  const [zeile] = (await client.query(STAND_SQL)).rows;
  if (!zeile) return null;
  return {
    link: zeile.link,
    zeilen: Number(zeile.zeilen),
    geladenAm: new Date(zeile.geladen_am).toISOString(),
    geprueftAm: new Date(zeile.geprueft_am).toISOString(),
  };
}

async function schreibePreise(client: Client, preiszeilen: AsyncIterable<Preiszeile>): Promise<number> {
  let gelesen = 0;
  for await (const paket of inPaketen(preiszeilen, PAKET_ZEILEN)) {
    gelesen += paket.length;
    const preise = paket.filter((zeile) => !istKurzwahl(zeile));
    await client.query(PREISE_SQL, [JSON.stringify(preise)]);
  }
  return gelesen;
}

async function uebernimmUnterSperre(client: Client, { link, preiszeilen, bisherGeprueftAtMs, geprueftAtMs }: Fassung): Promise<void> {
  const [sperre] = (await client.query(SPERRE_SQL)).rows;
  if (!sperre?.erhalten) return;
  const stand = await liesStand(client);
  const inzwischenGeprueft = (stand && Date.parse(stand.geprueftAm)) !== bisherGeprueftAtMs;
  if (inzwischenGeprueft) return;
  const geprueftAm = new Date(geprueftAtMs).toISOString();
  if (stand?.link === link) {
    await client.query(GEPRUEFT_SQL, [geprueftAm]);
    return;
  }
  await client.query(PREISE_LOESCHEN_SQL);
  const zeilen = await schreibePreise(client, preiszeilen);
  await client.query(STAND_SCHREIBEN_SQL, [link, zeilen, geprueftAm]);
}

async function liesKandidaten(client: Client, vorwahlen: string[]): Promise<Preiszeile[]> {
  const { rows } = await client.query(KANDIDATEN_SQL, [vorwahlen]);
  return rows.map(({ land, zielvorwahl, herkunft, mikro_usd: mikroUsd, genau }) => ({ land, zielvorwahl, herkunft, mikroUsd: Number(mikroUsd), genau }));
}

export function makePostgresPreisliste(runner: Runner): Preisliste {
  return {
    stand: () => runner.withClient(liesStand),
    hatPreise: () => runner.withClient(async (client) => (await client.query(HAT_PREISE_SQL)).rows.length > 0),
    preisJeMinute: async ({ von, nach }) => {
      const vorwahlen = [...vorwahlenVon(von), ...vorwahlenVon(nach)];
      const zeilen = await runner.withClient((client) => liesKandidaten(client, vorwahlen));
      return waehlePreis({ von, nach, zeilen });
    },
    uebernimm: (fassung) =>
      runner.withClient((client, verwerfen) =>
        inEigenerTransaktion(client, { grund: GRUND, verwerfen }, () => uebernimmUnterSperre(client, fassung)),
      ),
  };
}
