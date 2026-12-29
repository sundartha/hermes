import { istKurzwahl, vorwahlenVon, waehlePreis, type BeschriebenePreiszeile, type Preiszeile } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, type Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { inPaketen } from "../utils/eingang.ts";

const PAKET_ZEILEN = 1000;
const LESEPAKET_ZEILEN = 500;
const GRUND = "Preisliste für alle Kunden, ganz oder gar nicht";
const LESEGRUND = "Preisliste für alle Kunden, alle Zeilen aus einer Fassung";

const SPERRE_SQL = `SELECT pg_try_advisory_xact_lock(hashtext('telnyx_preisliste')) AS erhalten`;
const STAND_SQL = `SELECT link, zeilen, geladen_am, geprueft_am,
  (SELECT beschreibung IS NULL FROM telnyx_preis LIMIT 1) AS ohne_beschreibungen
  FROM telnyx_preisliste`;
const PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau, beschreibung)
  SELECT land, zielvorwahl, herkunft, "mikroUsd", genau, beschreibung
  FROM jsonb_to_recordset($1::jsonb) AS preis(land text, zielvorwahl text, herkunft text[], "mikroUsd" bigint, genau boolean, beschreibung text)`;
const PREISE_LOESCHEN_SQL = `DELETE FROM telnyx_preis`;
const STAND_SCHREIBEN_SQL = `INSERT INTO telnyx_preisliste (link, zeilen, geladen_am, geprueft_am) VALUES ($1, $2, $3, $3)
  ON CONFLICT (einzige) DO UPDATE
  SET link = EXCLUDED.link, zeilen = EXCLUDED.zeilen, geladen_am = EXCLUDED.geladen_am, geprueft_am = EXCLUDED.geprueft_am`;
const GEPRUEFT_SQL = `UPDATE telnyx_preisliste SET geprueft_am = $1`;
const HAT_PREISE_SQL = `SELECT 1 FROM telnyx_preis LIMIT 1`;
const KANDIDATEN_SQL = `SELECT land, zielvorwahl, herkunft, mikro_usd, genau, beschreibung FROM telnyx_preis WHERE zielvorwahl = ANY($1::text[])`;
const VORWAHLEN_OEFFNEN_SQL = `DECLARE vorwahlpreise NO SCROLL CURSOR FOR
  SELECT land, zielvorwahl, herkunft, mikro_usd, genau, beschreibung FROM telnyx_preis WHERE NOT genau ORDER BY zielvorwahl COLLATE "C"`;
const VORWAHLEN_HOLEN_SQL = `FETCH ${String(LESEPAKET_ZEILEN)} FROM vorwahlpreise`;

interface Zeile extends Omit<BeschriebenePreiszeile, "mikroUsd"> {
  mikro_usd: string | number;
  erhalten: boolean;
  link: string;
  zeilen: string | number;
  geladen_am: string | Date;
  geprueft_am: string | Date;
  ohne_beschreibungen: boolean | null;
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
  ohneBeschreibungen: boolean;
}

interface Fassung {
  link: string;
  preiszeilen: AsyncIterable<BeschriebenePreiszeile>;
  bisherGeprueftAtMs: number | null;
  geprueftAtMs: number;
}

export interface Preisliste {
  stand: () => Promise<PreislisteStand | null>;
  hatPreise: () => Promise<boolean>;
  preisJeMinute: (nummern: { von: string; nach: string }) => Promise<number | null>;
  mitVorwahlpreisen: <T>(arbeit: (zeilen: AsyncIterable<BeschriebenePreiszeile>) => Promise<T>) => Promise<T>;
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
    ohneBeschreibungen: zeile.ohne_beschreibungen === true,
  };
}

async function schreibePreise(client: Client, preiszeilen: AsyncIterable<BeschriebenePreiszeile>): Promise<number> {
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
  if (stand?.link === link && !stand.ohneBeschreibungen) {
    await client.query(GEPRUEFT_SQL, [geprueftAm]);
    return;
  }
  await client.query(PREISE_LOESCHEN_SQL);
  const zeilen = await schreibePreise(client, preiszeilen);
  await client.query(STAND_SCHREIBEN_SQL, [link, zeilen, geprueftAm]);
}

function preiszeileAus({ land, zielvorwahl, herkunft, mikro_usd: mikroUsd, genau, beschreibung }: Zeile): BeschriebenePreiszeile {
  return { land, zielvorwahl, herkunft, mikroUsd: Number(mikroUsd), genau, beschreibung };
}

async function liesKandidaten(client: Client, vorwahlen: string[]): Promise<Preiszeile[]> {
  const { rows } = await client.query(KANDIDATEN_SQL, [vorwahlen]);
  return rows.map(preiszeileAus);
}

async function* liesVorwahlpreise(client: Client): AsyncGenerator<BeschriebenePreiszeile> {
  await client.query(VORWAHLEN_OEFFNEN_SQL);
  let gelesen: Zeile[];
  do {
    gelesen = (await client.query(VORWAHLEN_HOLEN_SQL)).rows;
    yield* gelesen.map(preiszeileAus);
  } while (gelesen.length === LESEPAKET_ZEILEN);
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
    mitVorwahlpreisen: (arbeit) =>
      runner.withClient((client, verwerfen) =>
        inEigenerTransaktion(client, { grund: LESEGRUND, verwerfen }, () => arbeit(liesVorwahlpreise(client))),
      ),
    uebernimm: (fassung) =>
      runner.withClient((client, verwerfen) =>
        inEigenerTransaktion(client, { grund: GRUND, verwerfen }, () => uebernimmUnterSperre(client, fassung)),
      ),
  };
}
