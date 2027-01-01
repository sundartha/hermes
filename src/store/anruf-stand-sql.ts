import { z } from "zod";

import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { macheLaufendeVerbindung } from "./verbindung.ts";

const STAENDE_SQL = "SELECT id, xmin::text AS stand FROM call WHERE id = ANY($1::text[])";

const STAENDE = z.array(z.object({ id: z.string(), stand: z.string() }));

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;

export const macheAnrufStaende =
  (runner: Laeufer) =>
  async (callIds: string[]): Promise<z.infer<typeof STAENDE>> =>
    STAENDE.parse(await liesUeberAlleKunden(runner, STAENDE_SQL, { werte: [callIds], fristMs: LEITUNGSPLATZ_DB_FRIST_MS }));
