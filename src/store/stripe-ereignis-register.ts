import { randomUUID } from "node:crypto";
import {
  STRIPE_EREIGNIS_ABFRAGE_FRIST_MS,
  STRIPE_EREIGNIS_SPERRE_ABLAUF_MS,
} from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
import { wartenBisFrei } from "./stripe-ereignis-regeln.ts";
import type { Runner } from "./schreibvorgaenge.ts";
import { jetztMs, schlafe } from "../utils/eingang.ts";

const GRUND = "Die Sperre muss für andere Instanzen sofort sichtbar sein";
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

export interface StripeEreignisRegister {
  mitSchluessel: <T>(schluessel: string, arbeit: () => Promise<T>) => Promise<T>;
}

export function makeStripeEreignisRegister(runner: Runner<[client: Verbindung]>): StripeEreignisRegister {
  const abfrage = (sql: string, werte: unknown[]) =>
    runner.withClient((client) =>
      inEigenerTransaktion(client, { grund: GRUND, fristMs: STRIPE_EREIGNIS_ABFRAGE_FRIST_MS }, () =>
        client.query(sql, werte),
      ),
    );

  async function nehmen(schluessel: string, inhaber: string): Promise<unknown> {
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
