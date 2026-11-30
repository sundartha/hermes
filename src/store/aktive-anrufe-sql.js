import * as ops from "./state-ops.js";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
const MANDANTEN_SQL = `SELECT id FROM tenant ORDER BY id`;
const FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

export function macheAktiveAnrufeSql({ runner, zeilenZuAnrufen, eigene }) {
  const staende = new WeakMap();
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
  const standVon = (state, tenantId) => {
    if (!staende.has(state)) staende.set(state, new Map());
    const je = staende.get(state);
    if (!je.has(tenantId)) je.set(tenantId, { aktive: [], offen: 0, zuletztGelesen: false });
    return je.get(tenantId);
  };
  return {
    async fuer(state, tenantId) {
      const stand = standVon(state, tenantId);
      stand.offen += 1;
      let gelesen;
      try {
        gelesen = zeilenZuAnrufen(await ausDatenbank(tenantId), [], []);
      } catch (err) {
        stand.offen -= 1;
        stand.zuletztGelesen = false;
        throw err;
      }
      stand.aktive = gelesen;
      stand.offen -= 1;
      stand.zuletztGelesen = true;
      return stand.aktive;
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
    zaehlung(state, tenantId) {
      const hier = ops.activeCallsFor(state, tenantId).filter((call) => eigene.has(call.id));
      const stand = standVon(state, tenantId);
      const gemerkt = stand.offen === 0 && stand.zuletztGelesen ? [] : stand.aktive.filter((call) => !eigene.has(call.id));
      return [...hier, ...gemerkt];
    },
  };
}
