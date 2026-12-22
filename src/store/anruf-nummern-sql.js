import { SCHLUESSEL_ARTEN, schluesselHash } from "./anruf-schluessel.ts";

const BELEGT_SQL = `SELECT 1 FROM anruf_schluessel WHERE art IN ('${SCHLUESSEL_ARTEN.nummerVon}', '${SCHLUESSEL_ARTEN.nummerAn}')
  AND wert_hash = $1 LIMIT 1`;
const FEHLER = "[pg] anruf-nummern lesen fehlgeschlagen:";

export function macheAnrufNummernSql({ runner }) {
  return {
    aktivBelegt: (e164) => {
      if (!e164) return Promise.resolve(false);
      return runner
        .withClient(async (client) => {
          const { rows } = await client.query(BELEGT_SQL, [schluesselHash(e164)]);
          return rows.length > 0;
        })
        .catch((err) => {
          console.error(FEHLER, err.message);
          throw err;
        });
    },
  };
}
