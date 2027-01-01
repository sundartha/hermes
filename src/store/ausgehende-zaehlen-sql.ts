import { z } from "zod";

import type { Leser } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const ZAEHLEN_SQL = `SELECT count(*)::int AS anzahl FROM call
  WHERE tenant_id = $1 AND direction = 'outbound' AND started_at >= $2 COLLATE "C"
    AND ($3::text IS NULL OR requested_by = $3) AND ($4::text IS NULL OR to_e164 = $4)`;

const ANZAHL = z.tuple([z.object({ anzahl: z.number() })]);

type ZaehleAusgehend = Leser["zaehleAusgehend"];

export const zaehleAusgehendMitVerbindung =
  (client: Verbindung): ZaehleAusgehend =>
  async (sinceIso, { tenantId, requestedBy = null, to = null }) => {
    const { rows } = await client.query(ZAEHLEN_SQL, [tenantId, sinceIso, requestedBy, to]);
    const [{ anzahl }] = ANZAHL.parse(rows);
    return anzahl;
  };

export const macheAusgehendeZaehlen =
  (runner: Runner<[client: Verbindung]>): ZaehleAusgehend =>
  async (sinceIso, filter) => {
    const { tenantId } = filter;
    if (!tenantId) throw new Error("countOutboundCallsSince: tenantId ist Pflicht");
    return runner.withClient((client) => imMandantenArbeit(client, { tenantId }, () => zaehleAusgehendMitVerbindung(client)(sinceIso, filter)));
  };
