import { createHash } from "node:crypto";

import { z } from "zod";

import { TTS_ABLAGE_DB_FRIST_MS, TTS_ABLAGE_TAKT_MS } from "../../begriffe/eingang.ts";
import { inEigenerTransaktion, type leseVerbindung } from "../../store/eingang.js";
import { MS_PER_SECOND, imHintergrund, stelleWecker } from "../../utils/eingang.ts";

type Laeufer = typeof leseVerbindung;
type Client = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];
type Synthese = Promise<{ bytes: Uint8Array } | { fehler: unknown }>;

export interface TtsAudio {
  bytes: PromiseLike<Uint8Array> | Uint8Array;
  contentType: string;
}

export interface TtsAbruf {
  bytes: Uint8Array;
  contentType: string;
}

interface SatzAblage {
  ablegen: (token: string, audio: TtsAudio, optionen?: { ttlMs?: number }) => Promise<{ fertig: Promise<boolean> }>;
  holen: (token: string) => Promise<TtsAbruf | null>;
  lesen: (token: string) => Promise<TtsAbruf | null>;
  freigeben: (token: string) => Promise<void>;
}

const ZEILEN: z.ZodType<TtsAbruf[]> = z.array(z.object({ bytes: z.instanceof(Uint8Array), contentType: z.string() }));

const GRUND = "Die Reservierung muss vor dem Abruf durch den Anbieter sichtbar sein";
const RESERVIEREN_SQL = `INSERT INTO tts_ablage (token_hash, expires_at) VALUES ($1, now() + make_interval(secs => $2))`;
const FUELLEN_SQL = `UPDATE tts_ablage SET content_type = $2, bytes = $3 WHERE token_hash = $1 AND expires_at > now()`;
const VERWERFEN_SQL = `DELETE FROM tts_ablage WHERE token_hash = $1`;
const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM tts_ablage WHERE expires_at <= now()`;
const ENTNEHMEN_SQL = `DELETE FROM tts_ablage WHERE token_hash = $1 AND expires_at > now() AND bytes IS NOT NULL
  RETURNING bytes, content_type AS "contentType"`;
const LESEN_SQL = `SELECT bytes, content_type AS "contentType" FROM tts_ablage WHERE token_hash = $1 AND expires_at > now() AND bytes IS NOT NULL`;
const NOCH_GUELTIG_SQL = `SELECT 1 FROM tts_ablage WHERE token_hash = $1 AND expires_at > now()`;

const textVon = (fehler: unknown): unknown => (fehler instanceof Error ? fehler.message : fehler);
const meldeNichtAbgelegt = (fehler: unknown): void => {
  console.error("[tts-ablage] Satz nicht abgelegt:", textVon(fehler));
};
const warte = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    stelleWecker(resolve, ms);
  });
const hashVon = (token: string): string => createHash("sha256").update(token).digest("hex");

export function macheTtsAblage({ lesend, ttlMs }: { lesend: Laeufer; ttlMs: number }): SatzAblage {
  const inTransaktion = <Ergebnis>(arbeit: (client: Client) => Promise<Ergebnis>): Promise<Ergebnis> =>
    lesend.withClient((client) =>
      inEigenerTransaktion(client, { grund: GRUND, fristMs: TTS_ABLAGE_DB_FRIST_MS }, () => arbeit(client)),
    );

  async function fuellen(token: string, { bytes, contentType }: TtsAbruf): Promise<boolean> {
    const { rowCount } = await inTransaktion((client) =>
      client.query(FUELLEN_SQL, [hashVon(token), contentType, bytes]),
    );
    return rowCount === 1;
  }

  async function verwerfen(token: string): Promise<void> {
    try {
      await inTransaktion((client) => client.query(VERWERFEN_SQL, [hashVon(token)]));
    } catch (fehler) {
      console.error("[tts-ablage] Zeile nicht verworfen, bleibt bis zum Ablauf:", textVon(fehler));
    }
  }

  async function fuellenOderVerwerfen(token: string, contentType: string, synthese: Synthese): Promise<boolean> {
    try {
      const ergebnis = await synthese;
      if ("fehler" in ergebnis) throw ergebnis.fehler;
      return await fuellen(token, { bytes: ergebnis.bytes, contentType });
    } catch (fehler) {
      meldeNichtAbgelegt(fehler);
      await verwerfen(token);
      return false;
    }
  }

  const ablegen: SatzAblage["ablegen"] = async (token, audio, { ttlMs: eigeneTtlMs = ttlMs } = {}) => {
    const synthese: Synthese = Promise.resolve(audio.bytes).then(
      (bytes) => ({ bytes }),
      (fehler: unknown) => ({ fehler }),
    );
    await inTransaktion((client) => client.query(RESERVIEREN_SQL, [hashVon(token), eigeneTtlMs / MS_PER_SECOND]));
    const fertig = fuellenOderVerwerfen(token, audio.contentType, synthese);
    imHintergrund(() => fertig, meldeNichtAbgelegt);
    return { fertig };
  };

  async function entnehmenOderPruefen(token: string, abrufSql: string): Promise<{ audio?: TtsAbruf; wartet: boolean }> {
    return inTransaktion(async (client) => {
      await client.query(ABGELAUFENE_LOESCHEN_SQL);
      const { rows } = await client.query(abrufSql, [hashVon(token)]);
      const [audio] = ZEILEN.parse(rows);
      if (audio) return { audio, wartet: false };
      const gueltig = await client.query(NOCH_GUELTIG_SQL, [hashVon(token)]);
      return { wartet: gueltig.rows.length === 1 };
    });
  }

  async function abrufen(token: string, abrufSql: string): Promise<TtsAbruf | null> {
    try {
      for (;;) {
        const { audio, wartet } = await entnehmenOderPruefen(token, abrufSql);
        if (audio) return audio;
        if (!wartet) return null;
        await warte(TTS_ABLAGE_TAKT_MS);
      }
    } catch (fehler) {
      console.error("[tts-ablage] Abruf nicht moeglich, wird abgelehnt:", textVon(fehler));
      return null;
    }
  }

  return {
    ablegen,
    holen: (token) => abrufen(token, ENTNEHMEN_SQL),
    lesen: (token) => abrufen(token, LESEN_SQL),
    freigeben: verwerfen,
  };
}
