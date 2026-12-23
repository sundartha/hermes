import { START_SPERRE_NAMENSRAUM } from "../begriffe/speicher.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.js";

const SPERRE_NEHMEN_SQL = `SELECT pg_try_advisory_lock($1, $2) AS erhalten`;
const SPERRE_GEBEN_SQL = `SELECT pg_advisory_unlock($1, $2)`;

export function mitStartSperre(runner, routine, arbeit) {
  return runner.withClient(async (client) => {
    const schluessel = [START_SPERRE_NAMENSRAUM, routine];
    const { rows } = await client.query(SPERRE_NEHMEN_SQL, schluessel);
    if (!rows[0].erhalten) return { uebersprungen: true };
    try {
      return { uebersprungen: false, ergebnis: await arbeit() };
    } finally {
      await client.query(SPERRE_GEBEN_SQL, schluessel);
    }
  });
}

const NUMMER_SQL = `SELECT 1 FROM number LIMIT 1`;
const NUMMER_NAECHSTES_SQL = `SELECT CASE WHEN EXISTS (SELECT 1 FROM number) THEN '-infinity'::timestamptz END AS ab`;

export async function nummernVorhanden(runner) {
  const ergebnisse = await jeMandantMitArbeit(runner, {
    art: "nummer",
    bis: "infinity",
    arbeit: async (client) => (await client.query(NUMMER_SQL)).rows.length > 0,
    naechstesSql: NUMMER_NAECHSTES_SQL,
    genug: (hatNummer) => hatNummer,
  });
  return ergebnisse.some(Boolean);
}
