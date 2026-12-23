import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { SCHLUESSEL_SUCHEN_SQL, schluesselHash } from "./anruf-schluessel.ts";
import { imMandanten } from "./fristen-sql.js";

export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const EINZELN_SQL = `SELECT * FROM call WHERE id = $1 AND tenant_id = $2 AND status = 'active'`;
const MANDANTEN_SQL = `SELECT DISTINCT tenant_id AS id FROM anruf_frist WHERE art = 'beginn' ORDER BY tenant_id`;
const BEGINN_SQL = `SELECT call_id, tenant_id, faellig_um FROM anruf_frist WHERE art = 'beginn'`;
const FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

export function macheAktiveAnrufeSql({ runner, zeilenZuAnrufen, wache }) {
  const meldeFehler = (err) => {
    console.error(FEHLER, err.message);
    throw err;
  };
  const ausDatenbank = (tenantId) =>
    runner.withClient((client) => imMandanten(client, tenantId, [AKTIVE_SQL, [tenantId]])).catch(meldeFehler);
  const ueberSchluessel = (art, wert) =>
    runner.withClient(async (client) => {
      const treffer = (await client.query(SCHLUESSEL_SUCHEN_SQL, [art, schluesselHash(wert)])).rows;
      const zeilen = [];
      for (const { call_id: callId, tenant_id: tenantId } of treffer) {
        zeilen.push(...(await imMandanten(client, tenantId, [EINZELN_SQL, [callId, tenantId]])));
      }
      return zeilen;
    });
  return {
    async mitSchluessel(art, wert) {
      try {
        return zeilenZuAnrufen(await ueberSchluessel(art, wert), [], []);
      } catch (err) {
        console.error(FEHLER, err.message);
        throw err;
      }
    },
    async fuer(tenantId) {
      const lesen = wache.lesenBeginnt(tenantId);
      let gelesen;
      try {
        gelesen = zeilenZuAnrufen(await ausDatenbank(tenantId), [], []);
      } catch (err) {
        lesen.gescheitert();
        throw err;
      }
      lesen.gelungen(gelesen);
      return gelesen;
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
