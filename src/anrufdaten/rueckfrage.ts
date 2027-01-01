import { z } from "zod";

import { LEITUNGSPLATZ_DB_FRIST_MS, offeneRueckfrage, type GespeicherteRueckfrage } from "../begriffe/eingang.ts";
import { imMandantenArbeit, type leseVerbindung } from "../store/eingang.js";

type Laeufer = typeof leseVerbindung;

export interface Verbindungen {
  lesend: Laeufer;
  schreibend: Laeufer;
}

interface RueckfrageStand {
  consult: GespeicherteRueckfrage | null;
  status: string | null;
  auswertung?: string | null;
}

export interface RueckfrageAblage {
  rueckfrageGelesen: (callId: string, tenantId: string, nachKennung: string | null | undefined) => Promise<RueckfrageStand>;
  zustellungSchreiben: (callId: string, tenantId: string, eventId: string) => Promise<void>;
}

const ZEILEN = z.array(
  z.object({
    status: z.string(),
    consults: z.custom<GespeicherteRueckfrage[] | null>(),
    auswertung: z.string().nullable(),
  }),
);

const LESEN_SQL = `SELECT status, consults, auswertung FROM call WHERE id = $1`;
const ZUSTELLUNG_SETZEN_SQL = `UPDATE call SET consults = (
    SELECT jsonb_agg(
      CASE WHEN eintrag.value->>'id' = $2 AND eintrag.value->>'status' = 'open'
        AND COALESCE(eintrag.value->>'askDeliveredAt', '') = ''
      THEN eintrag.value || jsonb_build_object('askDeliveredAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE eintrag.value END
      ORDER BY eintrag.ordinality)
    FROM jsonb_array_elements(consults) WITH ORDINALITY AS eintrag(value, ordinality))
  WHERE id = $1 AND jsonb_typeof(consults) = 'array'`;

export function macheRueckfrage({ lesend, schreibend }: Verbindungen): RueckfrageAblage {
  return {
    rueckfrageGelesen: async (callId, tenantId, nachKennung) => {
      const { rows } = await lesend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, () => client.query(LESEN_SQL, [callId])),
      );
      const [zeile] = ZEILEN.parse(rows);
      if (!zeile) return { consult: null, status: null };
      return {
        consult: offeneRueckfrage(zeile.consults, nachKennung),
        status: zeile.status,
        auswertung: zeile.auswertung,
      };
    },
    zustellungSchreiben: async (callId, tenantId, eventId) => {
      await schreibend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, () =>
          client.query(ZUSTELLUNG_SETZEN_SQL, [callId, eventId]),
        ),
      );
    },
  };
}
