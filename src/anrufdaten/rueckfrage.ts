import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import type { Laeufer } from "./typen.ts";

export interface RueckfrageAblage {
  zustellungSchreiben: (callId: string, tenantId: string, eventId: string) => Promise<void>;
}

const ZUSTELLUNG_SETZEN_SQL = `UPDATE call SET consults = (
    SELECT jsonb_agg(
      CASE WHEN eintrag.value->>'id' = $2 AND eintrag.value->>'status' = 'open'
        AND COALESCE(eintrag.value->>'askDeliveredAt', '') = ''
      THEN eintrag.value || jsonb_build_object('askDeliveredAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE eintrag.value END
      ORDER BY eintrag.ordinality)
    FROM jsonb_array_elements(consults) WITH ORDINALITY AS eintrag(value, ordinality))
  WHERE id = $1 AND jsonb_typeof(consults) = 'array'`;

export function macheRueckfrage(schreibend: Laeufer): RueckfrageAblage {
  return {
    zustellungSchreiben: async (callId, tenantId, eventId) => {
      await schreibend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, () =>
          client.query(ZUSTELLUNG_SETZEN_SQL, [callId, eventId]),
        ),
      );
    },
  };
}
