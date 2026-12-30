import { z } from "zod";
import { POOL_GRENZEN } from "../utils/eingang.ts";
import type { Verbindung } from "./arbeitsschritt.ts";
import { inTransaktion } from "./im-mandanten-arbeit.ts";

const SPERRE_SQL = "SELECT pg_advisory_xact_lock(10366, 1)";
const DATENBANK_SQL = "SELECT quote_ident(current_database()) AS datenbank";
const DATENBANK_ANTWORT = z.object({ rows: z.tuple([z.object({ datenbank: z.string() })]) });

export function abfragefristAnRolleSetzen(client: Verbindung): Promise<void> {
  const fristMs = POOL_GRENZEN.statementTimeoutMs;
  return inTransaktion(client, { fristMs }, async () => {
    await client.query(SPERRE_SQL);
    const { datenbank } = DATENBANK_ANTWORT.parse(await client.query(DATENBANK_SQL)).rows[0];
    await client.query(`ALTER ROLE CURRENT_USER IN DATABASE ${datenbank} SET statement_timeout = ${String(fristMs)}`);
  });
}
