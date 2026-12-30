import type { Verwerfen } from "../db/im-mandanten-arbeit.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { innerhalbVerbindungsfrist } from "../db/verbindungsfrist.ts";
import { toteZeilen, type Tabellenzeilen, type ToteZeilen } from "./tote-zeilen.ts";

const FRIST_MS = 2000;
const VERBINDUNG_TOT = "Datenbankzustand: Datenbank antwortet nicht, Verbindung verworfen";

const ZUSTAND_SQL = `SELECT
    count(*) FILTER (WHERE usesysid IS NOT NULL AND datid IS NOT NULL
      AND (backend_type IS NULL OR backend_type = 'client backend'))::int AS belegt,
    current_setting('max_connections')::int AS grenze,
    COALESCE(max(extract(epoch FROM clock_timestamp() - xact_start))
      FILTER (WHERE datname = current_database() AND usesysid IS NOT NULL AND pid <> pg_backend_pid()), 0)::float8 AS "aeltesteTransaktionS",
    (SELECT COALESCE(json_agg(json_build_object('tabelle', schemaname || '.' || relname, 'lebend', GREATEST(n_live_tup, (SELECT reltuples::bigint FROM pg_class WHERE oid = relid)), 'tot', n_dead_tup)), '[]')
      FROM pg_stat_user_tables
      WHERE relid NOT IN (SELECT oid FROM pg_class WHERE relkind = 'p')) AS tabellen
  FROM pg_stat_activity`;

interface Serverwerte {
  belegt: number;
  grenze: number;
  aeltesteTransaktionS: number;
}

interface Zustandszeile extends Serverwerte {
  tabellen: Tabellenzeilen[];
}

interface Datenbankzustand extends Serverwerte {
  toteZeilen: ToteZeilen[];
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Leser<Zustandszeile>, verwerfen: Verwerfen) => Promise<T>) => Promise<T>;
}

export const macheDatenbankzustand = (runner: Laeufer) => async (): Promise<Datenbankzustand> => {
  const { rows } = await runner.withClient((client, verwerfen) =>
    innerhalbVerbindungsfrist(client.query(ZUSTAND_SQL), { fristMs: FRIST_MS, meldung: VERBINDUNG_TOT, verwerfen }),
  );
  const [zeile] = rows;
  if (!zeile) throw new Error("Die Abfrage des Datenbankzustands lieferte keine Zeile");
  const { tabellen, ...serverwerte } = zeile;
  return { ...serverwerte, toteZeilen: toteZeilen(tabellen) };
};
