import { SCHLUESSEL_SUCHEN_SQL, schluesselHash } from "./anruf-schluessel.ts";
import { imMandanten } from "./fristen-sql.js";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const EINZELN_SQL = `SELECT * FROM call WHERE id = $1 AND tenant_id = $2 AND status = 'active'`;
const MANDANTEN_SQL = `SELECT id FROM tenant ORDER BY id`;
const FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

export function macheAktiveAnrufeSql({ runner, zeilenZuAnrufen, wache }) {
  const ausDatenbank = (tenantId) =>
    runner
      .withClient(async (client) => {
        await client.query(KONTEXT_SQL, [tenantId]);
        return (await client.query(AKTIVE_SQL, [tenantId])).rows;
      })
      .catch((err) => {
        console.error(FEHLER, err.message);
        throw err;
      });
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
      const mandanten = await runner
        .withClient(async (client) => (await client.query(MANDANTEN_SQL)).rows)
        .catch((err) => {
          console.error(FEHLER, err.message);
          throw err;
        });
      const gelesen = [];
      for (const { id } of mandanten) gelesen.push(...zeilenZuAnrufen(await ausDatenbank(id), [], []));
      return gelesen;
    },
  };
}
