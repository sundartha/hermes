import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { MS_PER_DAY, jetztMs } from "../utils/eingang.ts";
import { jeKundeMitFaelligem } from "./kunde-mit-faelligem.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const MANDANT_LOESCHEN_SQL = `WITH segmente AS (SELECT count(*)::int AS anzahl FROM transcript_segment WHERE tenant_id = $1),
  weg AS (DELETE FROM call WHERE tenant_id = $1 RETURNING id)
  SELECT (SELECT count(*)::int FROM weg) AS calls, (SELECT anzahl FROM segmente) AS "transcriptSegments"`;

const anzahlSql = (cte: string): string => `WITH weg AS (${cte}) SELECT count(*)::int AS anzahl FROM weg`;
const MANDANT_AKTIONSPUNKTE_SQL = anzahlSql(`DELETE FROM action_item WHERE tenant_id = $1 RETURNING id`);
const MANDANT_MELDUNGEN_SQL = anzahlSql(`DELETE FROM notification WHERE tenant_id = $1 RETURNING id`);
const ABGELAUFEN = {
  aufgaben: `created_at < $3 COLLATE "C"`,
  anrufe: `status <> 'active' AND ended_at < $3 COLLATE "C"`,
  meldungen: `at < $3 COLLATE "C"`,
  belege: `result ? 'evidence' AND ended_at < $3 COLLATE "C"`,
};
const AUFBEWAHREN = {
  aufgaben: {
    suche: `SELECT id, tenant_id FROM action_item WHERE ${ABGELAUFEN.aufgaben}`,
    schreiben: `DELETE FROM action_item WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.aufgaben} RETURNING id`,
  },
  anrufe: {
    suche: `SELECT id, tenant_id FROM call WHERE ${ABGELAUFEN.anrufe}`,
    schreiben: `DELETE FROM call WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.anrufe} RETURNING id`,
  },
  meldungen: {
    suche: `SELECT id, tenant_id FROM notification WHERE ${ABGELAUFEN.meldungen}`,
    schreiben: `DELETE FROM notification WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.meldungen} RETURNING id`,
  },
  belege: {
    suche: `SELECT id, tenant_id FROM call WHERE ${ABGELAUFEN.belege}`,
    schreiben: `UPDATE call SET result = result - 'evidence' WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.belege} RETURNING id`,
  },
};
const grenze = (tage: number): string => new Date(jetztMs() - Math.max(tage, 0) * MS_PER_DAY).toISOString();

const GELOESCHT = z.tuple([z.object({ calls: z.number(), transcriptSegments: z.number() })]);
const ANZAHL = z.tuple([z.object({ anzahl: z.number() })]);

interface GeloeschteAnrufdaten {
  calls: number;
  transcriptSegments: number;
  actionItems: number;
  notifications: number;
}

interface Aufbewahrungsfristen {
  retentionDays: number;
  evidenceRetentionDays: number;
}

interface Aufgeraeumt {
  geloescht: { calls: number; actionItems: number; notifications: number; resultEvidence: number };
  kennungen: string[];
  fehler: unknown[];
}

export const anrufeDesKundenLoeschen = (runner: Runner<[client: Verbindung]>, tenantId: string): Promise<GeloeschteAnrufdaten> =>
  runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId }, async () => {
      const [{ calls, transcriptSegments }] = GELOESCHT.parse((await client.query(MANDANT_LOESCHEN_SQL, [tenantId])).rows);
      const [aktionspunkte] = ANZAHL.parse((await client.query(MANDANT_AKTIONSPUNKTE_SQL, [tenantId])).rows);
      const [meldungen] = ANZAHL.parse((await client.query(MANDANT_MELDUNGEN_SQL, [tenantId])).rows);
      return { calls, transcriptSegments, actionItems: aktionspunkte.anzahl, notifications: meldungen.anzahl };
    }),
  );

export async function abgelaufenesAufraeumen(
  laeufer: Parameters<typeof jeKundeMitFaelligem<{ id: string }>>[0],
  { retentionDays, evidenceRetentionDays }: Aufbewahrungsfristen,
): Promise<Aufgeraeumt> {
  const fehler: unknown[] = [];
  const raeume = async (art: keyof typeof AUFBEWAHREN, tage: number): Promise<string[]> => {
    const lauf = await jeKundeMitFaelligem(laeufer, { name: `aufbewahrung ${art}`, ...AUFBEWAHREN[art], werte: [grenze(tage)] });
    fehler.push(...lauf.fehler);
    return lauf.zeilen.map(({ id }) => id);
  };
  const raeumeNachFrist = async (art: keyof typeof AUFBEWAHREN): Promise<string[]> => (retentionDays > 0 ? raeume(art, retentionDays) : []);
  const actionItems = (await raeumeNachFrist("aufgaben")).length;
  const kennungen = await raeumeNachFrist("anrufe");
  const notifications = (await raeumeNachFrist("meldungen")).length;
  const resultEvidence = (await raeume("belege", evidenceRetentionDays)).length;
  return { geloescht: { calls: kennungen.length, actionItems, notifications, resultEvidence }, kennungen, fehler };
}
