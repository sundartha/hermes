import { randomUUID } from "node:crypto";
import {
  STRIPE_EREIGNIS_ABFRAGE_FRIST_MS,
  STRIPE_EREIGNIS_SPERRE_ABLAUF_MS,
} from "../begriffe/eingang.ts";
import { wartenBisFrei } from "./stripe-ereignis-regeln.js";
import { jetztMs, schlafe } from "../utils/eingang.ts";

const FRIST_SQL = `SELECT set_config('statement_timeout', $1, true)`;
const NEHMEN_SQL = `
  INSERT INTO stripe_ereignis_register AS r (schluessel, sperre_inhaber, sperre_bis)
  VALUES ($1, $2, now() + ($3::int * interval '1 millisecond'))
  ON CONFLICT (schluessel) DO UPDATE SET
    sperre_inhaber = EXCLUDED.sperre_inhaber,
    sperre_bis = EXCLUDED.sperre_bis
  WHERE r.sperre_bis IS NULL OR r.sperre_bis < now()
  RETURNING schluessel`;
const GEBEN_SQL = `
  UPDATE stripe_ereignis_register SET sperre_inhaber = NULL, sperre_bis = NULL
  WHERE schluessel = $1 AND sperre_inhaber = $2`;

export function makeStripeEreignisRegister(runner) {
  const abfrage = (sql, werte) =>
    runner.withClient(async (client) => {
      await client.query("BEGIN");
      try {
        await client.query(FRIST_SQL, [String(STRIPE_EREIGNIS_ABFRAGE_FRIST_MS)]);
        const ergebnis = await client.query(sql, werte);
        await client.query("COMMIT");
        return ergebnis;
      } catch (fehler) {
        await client.query("ROLLBACK").catch(() => {});
        throw fehler;
      }
    });

  async function nehmen(schluessel, inhaber) {
    const versuch = async () =>
      (await abfrage(NEHMEN_SQL, [schluessel, inhaber, STRIPE_EREIGNIS_SPERRE_ABLAUF_MS])).rows[0];
    return wartenBisFrei({ versuch, jetzt: jetztMs, schlafen: schlafe });
  }

  return {
    async mitSchluessel(schluessel, arbeit) {
      const inhaber = randomUUID();
      await nehmen(schluessel, inhaber);
      try {
        return await arbeit();
      } finally {
        await abfrage(GEBEN_SQL, [schluessel, inhaber]);
      }
    },
  };
}
