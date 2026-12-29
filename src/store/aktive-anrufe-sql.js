import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { imMandanten } from "./fristen-sql.js";

export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const EINZELN_SQL = `SELECT * FROM call WHERE id = $1 AND tenant_id = $2 AND status = 'active'`;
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
  const ueberSchluessel = async (schluessel, wert) => {
    const treffer = await anrufFinden.nachSchluessel(schluessel, wert);
    if (treffer.length === 0) return [];
    return runner.withClient(async (client) => {
      const zeilen = [];
      for (const { id, tenant_id: tenantId } of treffer) {
        zeilen.push(...(await imMandanten(client, tenantId, [EINZELN_SQL, [id, tenantId]])));
      }
      return zeilen;
    });
  };
  return {
    async mitSchluessel(schluessel, wert) {
      return zeilenZuAnrufen(await ueberSchluessel(schluessel, wert).catch(meldeFehler), [], []);
    },
    async fuer(tenantId) {
      return zeilenZuAnrufen(await ausDatenbank(tenantId), [], []);
    },
    async alle() {
      const zeilen = await runner
        .withClient(async (client) => {
          const mandanten = (await client.query(MANDANTEN_SQL)).rows;
          const gelesen = [];
          for (const { id } of mandanten) gelesen.push(...(await imMandanten(client, id, [AKTIVE_SQL, [id]])));
          return gelesen;
        })
        .catch(meldeFehler);
      return zeilenZuAnrufen(zeilen, [], []);
    },
    async beginne() {
      const { rows } = await runner.withClient((client) => client.query(BEGINN_SQL)).catch(meldeFehler);
      return rows.map((zeile) => ({
        id: zeile.call_id,
        tenantId: zeile.tenant_id,
        status: ANRUF_AKTIV,
        answeredAt: zeile.faellig_um.toISOString(),
      }));
    },
  };
}
