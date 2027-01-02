import { z } from "zod";
import type { Laeufer } from "../store/eingang.ts";

const WUENSCHE_JE_SEITE = 50;
const ANLEGEN_SQL = "INSERT INTO kundenwunsch (eingegangen_at, wunsch, email, sprache, herkunft) VALUES ($1, $2, $3, $4, $5)";
const SEITE_SQL = `SELECT id::text AS id, eingegangen_at, wunsch, email, sprache, herkunft FROM kundenwunsch
  WHERE $1::bigint IS NULL OR id < $1 ORDER BY kundenwunsch.id DESC LIMIT $2`;
const LOESCHEN_SQL = "DELETE FROM kundenwunsch WHERE id = $1 RETURNING id";
const ABGELAUFENE_LOESCHEN_SQL = "DELETE FROM kundenwunsch WHERE eingegangen_at < $1::timestamptz - interval '12 months'";

const HERKUNFT = z.enum(["startseite", "chat"]);
const ZEILEN = z.array(
  z.object({
    id: z.string(),
    eingegangen_at: z.date(),
    wunsch: z.string(),
    email: z.string().nullable(),
    sprache: z.string(),
    herkunft: HERKUNFT,
  }),
);

export type Herkunft = z.infer<typeof HERKUNFT>;
export type Runner = Laeufer;
type Zeile = z.infer<typeof ZEILEN>[number];

export interface NeuerWunsch {
  wunsch: string;
  email: string | null;
  sprache: string;
  herkunft: Herkunft;
}

export interface GespeicherterWunsch {
  id: string;
  eingegangenAt: Date;
  wunsch: string;
  email: string | null;
  sprache: string;
  herkunft: Herkunft;
}

export interface WunschAblage {
  anlegen: (wunsch: NeuerWunsch, jetzt: Date) => Promise<void>;
  seite: (vor: string | null) => Promise<{ wuensche: GespeicherterWunsch[]; weitere: boolean }>;
  loeschen: (id: string) => Promise<boolean>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

const alsWunsch = ({ eingegangen_at, ...zeile }: Zeile): GespeicherterWunsch => ({ ...zeile, eingegangenAt: eingegangen_at });

export function makeWunschAblage(runner: Runner): WunschAblage {
  const frage = async (sql: string, werte: unknown[]): Promise<unknown[]> => (await runner.withClient((client) => client.query(sql, werte))).rows;
  return {
    async anlegen({ wunsch, email, sprache, herkunft }, jetzt) {
      await frage(ANLEGEN_SQL, [jetzt, wunsch, email === "" ? null : email, sprache, herkunft]);
    },
    async seite(vor) {
      const zeilen = ZEILEN.parse(await frage(SEITE_SQL, [vor, WUENSCHE_JE_SEITE + 1]));
      return { wuensche: zeilen.slice(0, WUENSCHE_JE_SEITE).map(alsWunsch), weitere: zeilen.length > WUENSCHE_JE_SEITE };
    },
    async loeschen(id) {
      return (await frage(LOESCHEN_SQL, [id])).length > 0;
    },
    async abgelaufeneLoeschen(jetzt) {
      await frage(ABGELAUFENE_LOESCHEN_SQL, [jetzt]);
    },
  };
}
