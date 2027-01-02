import { z } from "zod";

import { NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import type { Laeufer } from "./typen.ts";

const MARKIERT = z.array(z.object({ id: z.string() }));

const MARKIEREN_SQL = `UPDATE call SET inbox_seen_at = $1 WHERE tenant_id = $2 AND id = ANY($3) AND inbox_seen_at IS NULL RETURNING id`;
const FEHLER = "[pg] posteingang lesen fehlgeschlagen:";

export const machePosteingangGesehen =
  (schreiber: Laeufer) =>
  async (tenantId: string, callIds: string[], zeitpunkt: string): Promise<string[]> => {
    try {
      return await schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () =>
          MARKIERT.parse((await client.query(MARKIEREN_SQL, [zeitpunkt, tenantId, callIds])).rows).map((zeile) => zeile.id)));
    } catch (err) {
      console.error(FEHLER, fehlerText(err));
      throw err;
    }
  };
