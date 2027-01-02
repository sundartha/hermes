import type { PoolClient } from "pg";

import { mitSchritten, type Verbindung, type Verwerfen } from "../db/arbeitsschritt.ts";
import { hauptPoolOptionen, poolFehlerZeile, ueberwacheClients } from "../utils/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

interface Skriptverbindung extends Verbindung {
  exec: (sql: string) => Promise<unknown>;
}

type Skriptlaeufer = Runner<[client: Skriptverbindung, verwerfen: Verwerfen]>;

interface Poolvorgaben extends Record<string, unknown> {
  name?: string;
}

interface PgPoolRunner {
  runner: Skriptlaeufer;
  close: () => Promise<void>;
  poolZustand: () => { wartend: number; offen: number };
}

const sichtAuf = (client: PoolClient): Skriptverbindung => ({
  query: (text, params) => client.query(text, params),
  exec: (sql) => client.query(sql),
});

export async function createPgPoolRunner(
  connectionString: string,
  { name = "haupt", ...ueberschreibungen }: Poolvorgaben = {},
): Promise<PgPoolRunner> {
  const pg = (await import("pg")).default;
  const pool = new pg.Pool(hauptPoolOptionen(connectionString, ueberschreibungen));
  pool.on("error", (err) => {
    console.error(poolFehlerZeile(name, err));
  });
  ueberwacheClients(pool, name);
  const runner = mitSchritten<Skriptverbindung>({
    async withClient(fn) {
      const client = await pool.connect();
      let verworfen: Error | true | undefined;
      try {
        return await fn(sichtAuf(client), (fehler) => {
          verworfen = fehler instanceof Error ? fehler : true;
        });
      } finally {
        client.release(verworfen);
      }
    },
  });
  return {
    runner,
    close: () => pool.end(),
    poolZustand: () => ({ wartend: pool.waitingCount, offen: pool.totalCount }),
  };
}

export async function mitDirekterVerbindung<Ergebnis>(
  connectionString: string,
  arbeit: (runner: Skriptlaeufer) => Promise<Ergebnis>,
): Promise<Ergebnis> {
  const { runner, close } = await createPgPoolRunner(connectionString, { name: "direkt", max: 1 });
  try {
    return await arbeit(runner);
  } finally {
    await close();
  }
}
