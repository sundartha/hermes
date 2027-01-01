import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";

type Anweisung = [sql: string, werte?: unknown[]];

export const imMandanten = (client: Verbindung, tenantId: string, anweisung: Anweisung): Promise<unknown[]> =>
  imMandantenArbeit(client, { tenantId }, async () => (await client.query(...anweisung)).rows);
