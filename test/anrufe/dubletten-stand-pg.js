import { warteBis } from "../pg-helpers.js";

const STAND_SQL = `SELECT id FROM call WHERE to_e164 = $1
  AND answered_at IS NOT NULL AND elevenlabs_conversation_id IS NOT NULL`;

export function anrufAbgehobenUndGebunden({ t, aenderungen }, sql, ziel) {
  return warteBis(t, { quellen: [aenderungen] }, async () => {
    const zeilen = (await sql(STAND_SQL, [ziel])).rows;
    return zeilen.length > 0 && zeilen;
  });
}
