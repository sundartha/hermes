import { zeilenBis } from "./hermes-mit-postgres.js";

const BEANTWORTET_SQL = "SELECT id FROM call WHERE to_e164 = $1 AND answered_at IS NOT NULL";

export function anrufBeantwortetBis(sql, ziel) {
  return zeilenBis(
    async () => (await sql(BEANTWORTET_SQL, [ziel])).rows,
    (zeilen) => zeilen.length > 0,
  );
}
