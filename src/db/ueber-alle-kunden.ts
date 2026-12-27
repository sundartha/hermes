import { SYSTEM_LESER } from "../begriffe/eingang.ts";
import { inTransaktion, type Verwerfen } from "./im-mandanten-arbeit.ts";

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
