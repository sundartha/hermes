import pg from "pg";
import { SYSTEM_LESER } from "../begriffe/eingang.ts";
import { config } from "../config.ts";
import { poolFehlerZeile, portalPoolOptionen, ueberwacheClients } from "../utils/eingang.ts";

const IS_SUPERUSER_ON = "on";

export async function assertNoBypassRls(client) {
  const { rows } = await client.query(
    `SELECT current_user                   AS rolname,
            current_setting('is_superuser') AS is_su,
            r.rolbypassrls                  AS rolbypassrls,
            EXISTS (SELECT 1 FROM pg_roles s
                    WHERE s.rolname = $1 AND pg_has_role(current_user, s.oid, 'USAGE')) AS erbt_system_leser
     FROM   pg_roles r
     WHERE  r.rolname = current_user`,
    [SYSTEM_LESER],
  );
  const row = rows[0];
  if (!row) {
    throw new Error(
      "[F5] Portal-Pool: aktive Rolle nicht in pg_roles gefunden - " +
        "Rollen-Status nicht pruefbar, Pool fail-closed abgelehnt.",
    );
  }
  if (row.is_su === IS_SUPERUSER_ON) {
    throw new Error(
      `[F5] Portal-Pool laeuft als Superuser (current_user=${row.rolname}). ` +
        "Superuser umgehen FORCE-RLS vollstaendig. Richte eine dedizierte " +
        "non-superuser NOBYPASSRLS-Rolle ein und setze DATABASE_URL auf deren Credentials.",
    );
  }
  if (row.rolbypassrls === true) {
    throw new Error(
      `[F5] Portal-Pool hat BYPASSRLS (current_user=${row.rolname}). ` +
        "BYPASSRLS umgeht FORCE-RLS vollstaendig. Entferne BYPASSRLS von der Rolle " +
        "oder nutze eine dedizierte NOBYPASSRLS-Rolle fuer DATABASE_URL.",
    );
  }
  if (row.erbt_system_leser === true) {
    throw new Error(
      `[F5] Portal-Pool erbt die Rolle ${SYSTEM_LESER} (current_user=${row.rolname}) und saehe ` +
        "ohne Wechsel alle Kunden. Vergib die Mitgliedschaft neu WITH INHERIT FALSE, SET TRUE.",
    );
  }
}

function neuerPortalPool() {
  const pool = new pg.Pool(portalPoolOptionen(config.store.databaseUrl));
  pool.on("error", (err) => console.error(poolFehlerZeile("portal", err)));
  ueberwacheClients(pool, "portal");
  return pool;
}

export async function createPortalRunner({ pool = neuerPortalPool() } = {}) {
  let client;
  try {
    client = await pool.connect();
    await assertNoBypassRls({ query: (text, params) => client.query(text, params) });
  } catch (fehler) {
    if (client) client.release();
    await pool.end();
    throw fehler;
  }
  client.release();
  return {
    withClient: async (fn) => {
      const verbindung = await pool.connect();
      try {
        return await fn({ query: (text, params) => verbindung.query(text, params) });
      } finally {
        verbindung.release();
      }
    },
    _pool: pool,
  };
}
