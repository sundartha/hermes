import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden, liesUeberAlleKundenMitVerbindung } from "../db/ueber-alle-kunden.ts";
import { imMandanten } from "./fristen-sql.js";

export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const EINZELN_SQL = `SELECT * FROM call WHERE id = $1 AND tenant_id = $2 AND status = 'active'`;
const ZUM_GESPRAECH_SQL = `SELECT id, tenant_id AS "tenantId", status, ended_at AS "endedAt", auswertung, summary_attempts > 0 AS "gespraechGesichert"
  FROM call WHERE id = $1 AND tenant_id = $2`;
const MANDANTEN_SQL = `SELECT DISTINCT tenant_id AS id FROM anruf_frist WHERE art = 'beginn' ORDER BY tenant_id`;
const BEGINN_SQL = `SELECT call_id, tenant_id, faellig_um FROM anruf_frist WHERE art = 'beginn'`;
const FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

export function macheAktiveAnrufeSql({ runner, anrufFinden, zeilenZuAnrufen }) {
  const meldeFehler = (err) => {
    console.error(FEHLER, err.message);
    throw err;
  };
  const ausDatenbank = (tenantId) =>
    runner.withClient((client) => imMandanten(client, tenantId, [AKTIVE_SQL, [tenantId]])).catch(meldeFehler);
  const ueberSchluessel = async (schluessel, wert, sql) => {
    const zeilen = [];
    for (const { id, tenant_id: tenantId } of await anrufFinden.nachSchluessel(schluessel, wert)) {
      zeilen.push(...(await runner.withClient((client) => imMandanten(client, tenantId, [sql, [id, tenantId]]))));
    }
    return zeilen;
  };
  return {
    async mitSchluessel(schluessel, wert) {
      return zeilenZuAnrufen(await ueberSchluessel(schluessel, wert, EINZELN_SQL).catch(meldeFehler), [], []);
    },
    async zumGespraech(conversationId) {
      const [anruf] = await ueberSchluessel("konversation", conversationId, ZUM_GESPRAECH_SQL);
      return anruf ?? null;
    },
    async fuer(tenantId) {
      return zeilenZuAnrufen(await ausDatenbank(tenantId), [], []);
    },
    async alle() {
      const zeilen = await runner
        .withClient(async (client) => {
          const mandanten = await liesUeberAlleKundenMitVerbindung(client, MANDANTEN_SQL);
          const gelesen = [];
          for (const { id } of mandanten) gelesen.push(...(await imMandanten(client, id, [AKTIVE_SQL, [id]])));
          return gelesen;
        })
        .catch(meldeFehler);
      return zeilenZuAnrufen(zeilen, [], []);
    },
    async beginne() {
      const zeilen = await liesUeberAlleKunden(runner, BEGINN_SQL).catch(meldeFehler);
      return zeilen.map((zeile) => ({
        id: zeile.call_id,
        tenantId: zeile.tenant_id,
        status: ANRUF_AKTIV,
        answeredAt: zeile.faellig_um.toISOString(),
      }));
    },
  };
}
