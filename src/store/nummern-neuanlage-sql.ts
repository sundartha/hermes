import { KONTEXT_SQL } from "./offene-auftraege-sql.js";

const NUMMERN_SQL = "SELECT id FROM number WHERE tenant_id = $1 AND id = ANY($2)";
const AUFTRAEGE_SQL = "SELECT id FROM provisioning_job WHERE tenant_id = $1 AND id = ANY($2)";

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { id: string }[] }>;
}

export interface Neuanlage {
  nummernIds: string[];
  auftragsIds: string[];
}

export interface Committet {
  nummern: Set<string>;
  auftraege: Set<string>;
}

const idsVon = ({ rows }: { rows: { id: string }[] }): Set<string> => new Set(rows.map(({ id }) => id));

export async function neuanlageCommittet(client: Client, tenantId: string, neu: Neuanlage): Promise<Committet> {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const nummern = idsVon(await client.query(NUMMERN_SQL, [tenantId, neu.nummernIds]));
    const auftraege = idsVon(await client.query(AUFTRAEGE_SQL, [tenantId, neu.auftragsIds]));
    await client.query("COMMIT");
    return { nummern, auftraege };
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw fehler;
  }
}
