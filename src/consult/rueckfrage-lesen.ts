import { z } from "zod";

import { LEITUNGSPLATZ_DB_FRIST_MS, offeneRueckfrage, type GespeicherteRueckfrage } from "../begriffe/eingang.ts";
import { imMandantenArbeit, type leseVerbindung } from "../store/eingang.js";

export type Laeufer = typeof leseVerbindung;

interface RueckfrageStand {
  consult: GespeicherteRueckfrage | null;
  status: string | null;
  auswertung?: string | null;
}

const ZEILEN = z.array(
  z.object({
    status: z.string(),
    consults: z.custom<GespeicherteRueckfrage[] | null>(),
    auswertung: z.string().nullable(),
  }),
);

const LESEN_SQL = `SELECT status, consults, auswertung FROM call WHERE id = $1`;

export const macheRueckfrageLesen =
  (lesend: Laeufer) =>
  async (callId: string, tenantId: string, nachKennung: string | null | undefined): Promise<RueckfrageStand> => {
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
  };
