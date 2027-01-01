import { z } from "zod";

import { istKurzwahl, vorwahlenVon, waehlePreis, type BeschriebenePreiszeile, type Preiszeile } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
import { DATENBANKZAHL, inPaketen } from "../utils/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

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

const SPERRE = z.tuple([z.object({ erhalten: z.boolean() })]);
const STAND = z.array(
  z.object({
    link: z.string(),
    zeilen: DATENBANKZAHL,
    geladen_am: z.date(),
    geprueft_am: z.date(),
    ohne_beschreibungen: z.boolean().nullable(),
  }),
);
const PREISZEILEN = z.array(
  z
    .object({
      land: z.string(),
      zielvorwahl: z.string(),
      herkunft: z.array(z.string()),
      mikro_usd: DATENBANKZAHL,
      genau: z.boolean(),
      beschreibung: z.string().nullable(),
    })
    .transform(({ mikro_usd: mikroUsd, ...zeile }): BeschriebenePreiszeile => ({ ...zeile, mikroUsd })),
);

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

async function liesStand(client: Verbindung): Promise<PreislisteStand | null> {
  const [zeile] = STAND.parse((await client.query(STAND_SQL)).rows);
  if (!zeile) return null;
  return {
    link: zeile.link,
    zeilen: zeile.zeilen,
    geladenAm: zeile.geladen_am.toISOString(),
    geprueftAm: zeile.geprueft_am.toISOString(),
    ohneBeschreibungen: zeile.ohne_beschreibungen === true,
  };
}

async function schreibePreise(client: Verbindung, preiszeilen: AsyncIterable<BeschriebenePreiszeile>): Promise<number> {
  let gelesen = 0;
  for await (const paket of inPaketen(preiszeilen, PAKET_ZEILEN)) {
    gelesen += paket.length;
    const preise = paket.filter((zeile) => !istKurzwahl(zeile));
    await client.query(PREISE_SQL, [JSON.stringify(preise)]);
  }
  return gelesen;
}

async function uebernimmUnterSperre(client: Verbindung, { link, preiszeilen, bisherGeprueftAtMs, geprueftAtMs }: Fassung): Promise<void> {
  const [{ erhalten }] = SPERRE.parse((await client.query(SPERRE_SQL)).rows);
  if (!erhalten) return;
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

async function liesKandidaten(client: Verbindung, vorwahlen: string[]): Promise<Preiszeile[]> {
  return PREISZEILEN.parse((await client.query(KANDIDATEN_SQL, [vorwahlen])).rows);
}

async function* liesVorwahlpreise(client: Verbindung): AsyncGenerator<BeschriebenePreiszeile> {
  await client.query(VORWAHLEN_OEFFNEN_SQL);
  let gelesen: BeschriebenePreiszeile[];
  do {
    gelesen = PREISZEILEN.parse((await client.query(VORWAHLEN_HOLEN_SQL)).rows);
    yield* gelesen;
  } while (gelesen.length === LESEPAKET_ZEILEN);
}

export function makePostgresPreisliste(runner: Runner<[client: Verbindung]>): Preisliste {
  return {
    stand: () => runner.withClient(liesStand),
    hatPreise: () => runner.withClient(async (client) => (await client.query(HAT_PREISE_SQL)).rows.length > 0),
    preisJeMinute: async ({ von, nach }) => {
      const vorwahlen = [...vorwahlenVon(von), ...vorwahlenVon(nach)];
      const zeilen = await runner.withClient((client) => liesKandidaten(client, vorwahlen));
      return waehlePreis({ von, nach, zeilen });
    },
    mitVorwahlpreisen: (arbeit) =>
      runner.withClient((client) =>
        inEigenerTransaktion(client, { grund: LESEGRUND }, () => arbeit(liesVorwahlpreise(client))),
      ),
    uebernimm: (fassung) =>
      runner.withClient((client) =>
        inEigenerTransaktion(client, { grund: GRUND }, () => uebernimmUnterSperre(client, fassung)),
      ),
  };
}
