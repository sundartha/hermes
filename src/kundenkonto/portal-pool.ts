import pg from "pg";
import { z } from "zod";
import { config } from "../config.ts";
import type { Laeufer, Verbindung } from "../kundendaten/eingang.ts";
import { mitSchritten } from "../store/eingang.js";
import { laufendeAdresse, poolFehlerZeile, portalPoolOptionen, ueberwacheClients } from "../utils/eingang.ts";

const IS_SUPERUSER_ON = "on";

const ROLLEN = z.array(z.object({ rolname: z.string().optional(), is_su: z.string(), rolbypassrls: z.boolean() }));

export async function assertNoBypassRls(client: Pick<Verbindung, "query">): Promise<void> {
  const { rows } = await client.query(
    `SELECT current_user                   AS rolname,
            current_setting('is_superuser') AS is_su,
            r.rolbypassrls                  AS rolbypassrls
     FROM   pg_roles r
     WHERE  r.rolname = current_user`,
    [],
  );
  const row = ROLLEN.parse(rows)[0];
  if (!row) {
    throw new Error(
      "[F5] Portal-Pool: aktive Rolle nicht in pg_roles gefunden - " +
        "Rollen-Status nicht pruefbar, Pool fail-closed abgelehnt.",
    );
  }
  if (row.is_su === IS_SUPERUSER_ON) {
    throw new Error(
      `[F5] Portal-Pool laeuft als Superuser (current_user=${String(row.rolname)}). ` +
        "Superuser umgehen FORCE-RLS vollstaendig. Richte eine dedizierte " +
        "non-superuser NOBYPASSRLS-Rolle ein und setze DATABASE_URL auf deren Credentials.",
    );
  }
  if (row.rolbypassrls) {
    throw new Error(
      `[F5] Portal-Pool hat BYPASSRLS (current_user=${String(row.rolname)}). ` +
        "BYPASSRLS umgeht FORCE-RLS vollstaendig. Entferne BYPASSRLS von der Rolle " +
        "oder nutze eine dedizierte NOBYPASSRLS-Rolle fuer DATABASE_URL.",
    );
  }
}

function neuerPortalPool(): pg.Pool {
  const pool = new pg.Pool(portalPoolOptionen(laufendeAdresse(config.store)));
  pool.on("error", (err) => {
    console.error(poolFehlerZeile("portal", err));
  });
  ueberwacheClients(pool, "portal");
  return pool;
}

export async function createPortalRunner({ pool = neuerPortalPool() }: { pool?: pg.Pool } = {}): Promise<Laeufer & { _pool: pg.Pool }> {
  let client: pg.PoolClient | undefined;
  try {
    client = await pool.connect();
    await assertNoBypassRls(client);
  } catch (fehler) {
    if (client) client.release();
    await pool.end();
    throw fehler;
  }
  client.release();
  const runner = mitSchritten({
    withClient: async (fn) => {
      const verbindung = await pool.connect();
      let verworfen: Error | true | undefined;
      try {
        return await fn({ query: (text, params) => verbindung.query(text, params) }, (fehler) => {
          verworfen = fehler instanceof Error ? fehler : true;
        });
      } finally {
        verbindung.release(verworfen);
      }
    },
  });
  return { ...runner, _pool: pool };
}
