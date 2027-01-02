import { mitSchritten } from "../db/arbeitsschritt.ts";
import { hauptPoolOptionen, poolFehlerZeile, ueberwacheClients } from "../utils/eingang.ts";

const sichtAuf = (client) => ({
  query: (text, params) => client.query(text, params),
  exec: (sql) => client.query(sql),
});

export async function createPgPoolRunner(connectionString, { name = "haupt", ...ueberschreibungen } = {}) {
  const pg = (await import("pg")).default;
  const pool = new pg.Pool(hauptPoolOptionen(connectionString, ueberschreibungen));
  pool.on("error", (err) => {
    console.error(poolFehlerZeile(name, err));
  });
  ueberwacheClients(pool, name);
  const runner = mitSchritten({
    async withClient(fn) {
      const client = await pool.connect();
      let verworfen;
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

export async function mitDirekterVerbindung(connectionString, arbeit) {
  const { runner, close } = await createPgPoolRunner(connectionString, { name: "direkt", max: 1 });
  try {
    return await arbeit(runner);
  } finally {
    await close();
  }
}
