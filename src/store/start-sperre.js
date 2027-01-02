import { z } from "zod";

import { START_SPERRE_NAMENSRAUM } from "../begriffe/eingang.ts";

const SPERRE_NEHMEN_SQL = `SELECT pg_try_advisory_lock($1, $2) AS erhalten`;
const SPERRE_GEBEN_SQL = `SELECT pg_advisory_unlock($1, $2)`;

const SPERRE = z.object({ rows: z.tuple([z.object({ erhalten: z.boolean() })]) });

export function mitStartSperre(runner, routine, arbeit) {
  return runner.withClient(async (client) => {
    const schluessel = [START_SPERRE_NAMENSRAUM, routine];
    const [sperre] = SPERRE.parse(await client.query(SPERRE_NEHMEN_SQL, schluessel)).rows;
    if (!sperre.erhalten) return { uebersprungen: true };
    try {
      return { uebersprungen: false, ergebnis: await arbeit() };
    } finally {
      await client.query(SPERRE_GEBEN_SQL, schluessel);
    }
  });
}
