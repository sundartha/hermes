import { imMandantenArbeit } from "./im-mandanten-arbeit.ts";

const FINDEN_SQL = `SELECT tenant_id FROM mandant_arbeit WHERE art = $1 AND ab <= COALESCE($2::timestamptz, now()) ORDER BY tenant_id`;
const SPERREN_SQL = `SELECT 1 FROM mandant_arbeit WHERE art = $1 AND tenant_id = $2 FOR UPDATE`;
const setzenSql = (naechstesSql) => `WITH n AS (${naechstesSql}) UPDATE mandant_arbeit SET ab = n.ab FROM n WHERE art = $1 AND tenant_id = $2 AND n.ab IS NOT NULL`;
const loeschenSql = (naechstesSql) => `WITH n AS (${naechstesSql}) DELETE FROM mandant_arbeit WHERE art = $1 AND tenant_id = $2 AND (SELECT ab FROM n) IS NULL`;

export async function jeMandantMitArbeit(runner, { art, bis = null, arbeit, naechstesSql, genug = () => false }) {
  return runner.withClient(async (client) => {
    const { rows } = await client.query(FINDEN_SQL, [art, bis]);
    const ergebnisse = [];
    for (const { tenant_id: tenantId } of rows) {
      const ergebnis = await imMandantenArbeit(client, { tenantId }, async () => {
        const arbeitsErgebnis = await arbeit(client, tenantId);
        const { rows: gesperrt } = await client.query(SPERREN_SQL, [art, tenantId]);
        if (gesperrt.length === 0) return arbeitsErgebnis;
        await client.query(setzenSql(naechstesSql), [art, tenantId]);
        await client.query(loeschenSql(naechstesSql), [art, tenantId]);
        return arbeitsErgebnis;
      });
      ergebnisse.push(ergebnis);
      if (genug(ergebnis)) break;
    }
    return ergebnisse;
  });
}
