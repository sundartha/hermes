import { PLATZHALTER_ZIFFER, vorwahlenVon, waehlePreis, type Preiszeile } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, type Verwerfen } from "../db/im-mandanten-arbeit.ts";

const PAKET_ZEILEN = 1000;
const GRUND = "Preisliste für alle Kunden, ganz oder gar nicht";

const SPERRE_SQL = `SELECT pg_try_advisory_xact_lock(hashtext('telnyx_preisliste')) AS erhalten`;
const STAND_SQL = `SELECT link, zeilen, geladen_am, geprueft_am FROM telnyx_preisliste`;
const PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau)
  SELECT land, zielvorwahl, herkunft, "mikroUsd", genau
  FROM jsonb_to_recordset($1::jsonb) AS preis(land text, zielvorwahl text, herkunft text[], "mikroUsd" bigint, genau boolean)`;
const STAND_SCHREIBEN_SQL = `INSERT INTO telnyx_preisliste (link, zeilen) VALUES ($1, $2)`;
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

export interface Preisliste {
  stand: () => Promise<PreislisteStand | null>;
  preisJeMinute: (nummern: { von: string; nach: string }) => Promise<number | null>;
  ladeInLeere: (fassung: { link: string; preiszeilen: AsyncIterable<Preiszeile> }) => Promise<void>;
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
  let paket: Preiszeile[] = [];
  const schreibePaket = async (): Promise<void> => {
    if (paket.length === 0) return;
    await client.query(PREISE_SQL, [JSON.stringify(paket)]);
    paket = [];
  };
  for await (const zeile of preiszeilen) {
    gelesen += 1;
    if (!zeile.zielvorwahl.includes(PLATZHALTER_ZIFFER)) paket.push(zeile);
    if (paket.length === PAKET_ZEILEN) await schreibePaket();
  }
  await schreibePaket();
  return gelesen;
}

async function liesKandidaten(client: Client, vorwahlen: string[]): Promise<Preiszeile[]> {
  const { rows } = await client.query(KANDIDATEN_SQL, [vorwahlen]);
  return rows.map(({ land, zielvorwahl, herkunft, mikro_usd: mikroUsd, genau }) => ({ land, zielvorwahl, herkunft, mikroUsd: Number(mikroUsd), genau }));
}

export function makePostgresPreisliste(runner: Runner): Preisliste {
  return {
    stand: () => runner.withClient(liesStand),
    preisJeMinute: async ({ von, nach }) => {
      const vorwahlen = [...vorwahlenVon(von), ...vorwahlenVon(nach)];
      const zeilen = await runner.withClient((client) => liesKandidaten(client, vorwahlen));
      return waehlePreis({ von, nach, zeilen });
    },
    ladeInLeere: ({ link, preiszeilen }) =>
      runner.withClient((client, verwerfen) =>
        inEigenerTransaktion(client, { grund: GRUND, verwerfen }, async () => {
          const [sperre] = (await client.query(SPERRE_SQL)).rows;
          if (!sperre?.erhalten || (await liesStand(client))) return;
          const zeilen = await schreibePreise(client, preiszeilen);
          await client.query(STAND_SCHREIBEN_SQL, [link, zeilen]);
        }),
      ),
  };
}
