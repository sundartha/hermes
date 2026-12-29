import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";

const STAENDE_SQL = "SELECT id, xmin::text AS stand FROM call WHERE id = ANY($1::text[])";

interface AnrufStand {
  id: string;
  stand: string;
}

type Laeufer = Parameters<typeof liesUeberAlleKunden<AnrufStand>>[0];

export const macheAnrufStaende =
  (runner: Laeufer) =>
  (callIds: string[]): Promise<AnrufStand[]> =>
    liesUeberAlleKunden(runner, STAENDE_SQL, { werte: [callIds], fristMs: LEITUNGSPLATZ_DB_FRIST_MS });
