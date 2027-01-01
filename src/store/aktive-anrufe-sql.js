import { z } from "zod";

import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { fehlerText } from "../utils/eingang.ts";
import { kundenMitLaufendenAnrufen } from "./anruf-finden.ts";
import { zeilenZuAnrufen } from "./anruf-lesen.ts";

export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const EINZELN_SQL = `SELECT * FROM call WHERE id = $1 AND tenant_id = $2 AND status = 'active'`;
const ZUM_GESPRAECH_SQL = `SELECT id, tenant_id AS "tenantId", status, ended_at AS "endedAt", auswertung, summary_attempts > 0 AS "gespraechGesichert"
  FROM call WHERE id = $1 AND tenant_id = $2`;
const FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

const ZUM_GESPRAECH = z.array(
  z.object({
    id: z.string(),
    tenantId: z.string(),
    status: z.string(),
    endedAt: z.string().nullable(),
    auswertung: z.custom(),
    gespraechGesichert: z.boolean(),
  }),
);

function meldeFehler(err) {
  console.error(FEHLER, fehlerText(err));
  throw err;
}

export function macheAktiveAnrufeSql({ runner, anrufFinden }) {
  const lies = async (client, tenantId, [sql, werte]) =>
    imMandantenArbeit(client, { tenantId }, async () => (await client.query(sql, werte)).rows);
  const ueberSchluessel = async (schluessel, wert, sql) => {
    const zeilen = [];
    for (const { id, tenant_id: tenantId } of await anrufFinden.nachSchluessel(schluessel, wert)) {
      zeilen.push(...(await runner.withClient((client) => lies(client, tenantId, [sql, [id, tenantId]]))));
    }
    return zeilen;
  };
  return {
    mitSchluessel: async (schluessel, wert) =>
      zeilenZuAnrufen(await ueberSchluessel(schluessel, wert, EINZELN_SQL).catch(meldeFehler), [], []),
    zumGespraech: async (conversationId) =>
      ZUM_GESPRAECH.parse(await ueberSchluessel("konversation", conversationId, ZUM_GESPRAECH_SQL))[0] ?? null,
    fuer: async (tenantId) =>
      zeilenZuAnrufen(await runner.withClient((client) => lies(client, tenantId, [AKTIVE_SQL, [tenantId]])).catch(meldeFehler), [], []),
    async alle() {
      const zeilen = await runner
        .withClient(async (client) => {
          const gelesen = [];
          for (const tenantId of await kundenMitLaufendenAnrufen(client)) gelesen.push(...(await lies(client, tenantId, [AKTIVE_SQL, [tenantId]])));
          return gelesen;
        })
        .catch(meldeFehler);
      return zeilenZuAnrufen(zeilen, [], []);
    },
    async beginne() {
      const beginne = await anrufFinden.laufendeBeginne().catch(meldeFehler);
      return beginne.map(({ callId, tenantId, abgehobenUm }) => ({ id: callId, tenantId, status: ANRUF_AKTIV, answeredAt: abgehobenUm.toISOString() }));
    },
  };
}
