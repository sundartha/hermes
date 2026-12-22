const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
export const AKTIVE_SQL = `SELECT * FROM call WHERE tenant_id = $1 AND status = 'active' ORDER BY seq ASC`;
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
  return {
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
