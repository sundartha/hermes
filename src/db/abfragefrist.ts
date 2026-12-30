import { z } from "zod";
import { POOL_GRENZEN } from "../utils/eingang.ts";
import type { Verbindung } from "./arbeitsschritt.ts";
import { inTransaktion } from "./im-mandanten-arbeit.ts";

const SPERRE_SQL = "SELECT pg_advisory_xact_lock(10366, 1)";
const BEFEHL_SQL = "SELECT format('ALTER ROLE CURRENT_USER IN DATABASE %I SET statement_timeout = %s', current_database(), $1::int) AS befehl";
const BEFEHL_ANTWORT = z.object({ rows: z.tuple([z.object({ befehl: z.string() })]) });

export function abfragefristAnRolleSetzen(client: Verbindung): Promise<void> {
  const fristMs = POOL_GRENZEN.statementTimeoutMs;
  return inTransaktion(client, { fristMs }, async () => {
    await client.query(SPERRE_SQL);
    const { befehl } = BEFEHL_ANTWORT.parse(await client.query(BEFEHL_SQL, [fristMs])).rows[0];
    await client.query(befehl);
  });
}
