import { zeilenBis } from "./hermes-mit-postgres.js";

const STAND_SQL = `SELECT id FROM call WHERE to_e164 = $1
  AND answered_at IS NOT NULL AND elevenlabs_conversation_id IS NOT NULL`;

export function anrufAbgehobenUndGebundenBis(sql, ziel) {
  return zeilenBis(
    async () => (await sql(STAND_SQL, [ziel])).rows,
    (zeilen) => zeilen.length > 0,
  );
}
