import { uhrVorstellen } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const BEENDET_SQL = "SELECT ended_at IS NOT NULL AS beendet FROM call WHERE id = $1";

export async function ersterAbrufNachAuflegen(t, { instanzen, sql, aenderungen, callId }) {
  await warteBis(t, { quellen: [aenderungen] }, async () => (await sql(BEENDET_SQL, [callId])).rows[0]?.beendet === true);
  await Promise.all(instanzen.map((instanz) => uhrVorstellen(instanz, ERSTER_ABRUF_NACH_MS)));
}
