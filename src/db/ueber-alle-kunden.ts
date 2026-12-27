import { inTransaktion, type Verwerfen } from "./im-mandanten-arbeit.ts";

const SYSTEM_LESER = "hermes_system_leser";

const ERBENDE_ANMELDUNG_SQL = `SELECT a.rolname FROM pg_roles a JOIN pg_roles s ON s.rolname = $1
  WHERE a.rolname = current_user AND NOT a.rolsuper AND pg_has_role(a.oid, s.oid, 'USAGE')`;

interface Leser<Zeile> {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer<Zeile> {
  withClient: <T>(arbeit: (client: Leser<Zeile>, verwerfen?: Verwerfen) => Promise<T>) => Promise<T>;
}

export function liesUeberAlleKunden<Zeile>(runner: Laeufer<Zeile>, festeAbfrage: string, werte: unknown[] = []): Promise<Zeile[]> {
  return runner.withClient((client, verwerfen) =>
    inTransaktion(client, verwerfen, async () => {
      await client.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
      const { rows } = await client.query(festeAbfrage, werte);
      return rows;
    }),
  );
}

export async function pruefeSystemLeserNichtGeerbt(client: Leser<{ rolname: string }>): Promise<void> {
  const { rows } = await client.query(ERBENDE_ANMELDUNG_SQL, [SYSTEM_LESER]);
  const erbende = rows[0];
  if (!erbende) return;
  throw new Error(
    `Die Anmeldung ${erbende.rolname} erbt die Rolle ${SYSTEM_LESER} und saehe ohne Wechsel alle Kunden. ` +
      "Vergib die Mitgliedschaft neu WITH INHERIT FALSE, SET TRUE.",
  );
}
