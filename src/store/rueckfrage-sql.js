import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { pendingConsult } from "./state-ops.js";

const LESEN_SQL = `SELECT status, consults, auswertung FROM call WHERE id = $1`;
const ZUSTELLUNG_SETZEN_SQL = `UPDATE call SET consults = (
    SELECT jsonb_agg(
      CASE WHEN eintrag.value->>'id' = $2 AND eintrag.value->>'status' = 'open'
        AND COALESCE(eintrag.value->>'askDeliveredAt', '') = ''
      THEN eintrag.value || jsonb_build_object('askDeliveredAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE eintrag.value END
      ORDER BY eintrag.ordinality)
    FROM jsonb_array_elements(consults) WITH ORDINALITY AS eintrag(value, ordinality))
  WHERE id = $1 AND jsonb_typeof(consults) = 'array'`;

export const rueckfrageLeser = (sql) => ({
  rueckfrageGelesen: sql.lesen,
  zustellungSchreiben: sql.zustellungSetzen,
});

export function macheRueckfrageSql({ runner, schreiber = runner }) {
  const imMandanten = (tenantId, arbeit, zugang = runner) =>
    zugang.withClient((client, verwerfen) => imMandantenArbeit(client, { tenantId, verwerfen, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, arbeit));
  return {
    lesen: (callId, tenantId, afterEventId) =>
      imMandanten(tenantId, async (client) => {
        const { rows } = await client.query(LESEN_SQL, [callId]);
        if (rows.length === 0) return { consult: null, status: null };
        const zeile = rows[0];
        const zustand = { calls: [{ id: callId, consults: zeile.consults }] };
        return {
          consult: pendingConsult(zustand, callId, afterEventId),
          status: zeile.status,
          auswertung: zeile.auswertung,
        };
      }),
    zustellungSetzen: (callId, tenantId, eventId) =>
      imMandanten(tenantId, (client) => client.query(ZUSTELLUNG_SETZEN_SQL, [callId, eventId]), schreiber),
  };
}
