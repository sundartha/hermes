import { mitSchritten } from "../db/arbeitsschritt.ts";
import { hauptPoolOptionen, poolFehlerZeile, ueberwacheClients } from "../utils/eingang.ts";

const sichtAuf = (client) => ({
  query: (text, params) => client.query(text, params),
  exec: (sql) => client.query(sql),
});

export async function createPgPoolRunner(connectionString) {
  const pg = (await import("pg")).default;
  const pool = new pg.Pool(hauptPoolOptionen(connectionString));
  pool.on("error", (err) => console.error(poolFehlerZeile("haupt", err)));
  ueberwacheClients(pool, "haupt");
  const runner = mitSchritten({
    async withClient(fn) {
      const client = await pool.connect();
      let verworfen;
      try {
        return await fn(sichtAuf(client), (fehler) => {
          verworfen = fehler;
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
