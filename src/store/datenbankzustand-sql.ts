import type { Verwerfen } from "../db/im-mandanten-arbeit.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { innerhalbVerbindungsfrist } from "../db/verbindungsfrist.ts";

const FRIST_MS = 2000;
const VERBINDUNG_TOT = "Datenbankzustand: Datenbank antwortet nicht, Verbindung verworfen";

const ZUSTAND_SQL = `SELECT
    count(*) FILTER (WHERE usesysid IS NOT NULL AND datid IS NOT NULL
      AND (backend_type IS NULL OR backend_type = 'client backend'))::int AS belegt,
    current_setting('max_connections')::int AS grenze,
    COALESCE(max(extract(epoch FROM clock_timestamp() - xact_start))
      FILTER (WHERE datname = current_database() AND usesysid IS NOT NULL AND pid <> pg_backend_pid()), 0)::float8 AS "aeltesteTransaktionS"
  FROM pg_stat_activity`;

interface Datenbankzustand {
  belegt: number;
  grenze: number;
  aeltesteTransaktionS: number;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Leser<Datenbankzustand>, verwerfen: Verwerfen) => Promise<T>) => Promise<T>;
}

export const macheDatenbankzustand = (runner: Laeufer) => async (): Promise<Datenbankzustand> => {
  const { rows } = await runner.withClient((client, verwerfen) =>
    innerhalbVerbindungsfrist(client.query(ZUSTAND_SQL), { fristMs: FRIST_MS, meldung: VERBINDUNG_TOT, verwerfen }),
  );
  const [zustand] = rows;
  if (!zustand) throw new Error("Die Abfrage des Datenbankzustands lieferte keine Zeile");
  return zustand;
};
