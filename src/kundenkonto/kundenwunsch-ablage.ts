const WUENSCHE_JE_SEITE = 50;
const ANLEGEN_SQL = "INSERT INTO kundenwunsch (eingegangen_at, wunsch, email, sprache) VALUES ($1, $2, $3, $4)";
const SEITE_SQL = `SELECT id::text AS id, eingegangen_at, wunsch, email, sprache FROM kundenwunsch
  WHERE $1::bigint IS NULL OR id < $1 ORDER BY kundenwunsch.id DESC LIMIT $2`;
const LOESCHEN_SQL = "DELETE FROM kundenwunsch WHERE id = $1 RETURNING id";
const ABGELAUFENE_LOESCHEN_SQL = "DELETE FROM kundenwunsch WHERE eingegangen_at < $1::timestamptz - interval '12 months'";

interface Zeile {
  id: string;
  eingegangen_at: Date;
  wunsch: string;
  email: string | null;
  sprache: string;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

export interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

export interface NeuerWunsch {
  wunsch: string;
  email: string;
  sprache: string;
}

export interface GespeicherterWunsch {
  id: string;
  eingegangenAt: Date;
  wunsch: string;
  email: string | null;
  sprache: string;
}

export interface WunschAblage {
  anlegen: (wunsch: NeuerWunsch, jetzt: Date) => Promise<void>;
  seite: (vor: string | null) => Promise<{ wuensche: GespeicherterWunsch[]; weitere: boolean }>;
  loeschen: (id: string) => Promise<boolean>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

const alsWunsch = ({ eingegangen_at, ...zeile }: Zeile): GespeicherterWunsch => ({ ...zeile, eingegangenAt: eingegangen_at });

export function makeWunschAblage(runner: Runner): WunschAblage {
  const frage = async (sql: string, werte: unknown[]): Promise<Zeile[]> => (await runner.withClient((client) => client.query(sql, werte))).rows;
  return {
    async anlegen({ wunsch, email, sprache }, jetzt) {
      await frage(ANLEGEN_SQL, [jetzt, wunsch, email || null, sprache]);
    },
    async seite(vor) {
      const zeilen = await frage(SEITE_SQL, [vor, WUENSCHE_JE_SEITE + 1]);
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
