import { KONTEXT_SQL } from "./offene-auftraege-sql.js";
import type { Auftrag, AuftraegeSchreiber } from "./auftraege-schreiber-sql.ts";
import type { Nummer, NummernSchreiber } from "./nummern-schreiber-sql.ts";

const NUMMERN_SQL = "SELECT id FROM number WHERE tenant_id = $1 AND id = ANY($2)";
const AUFTRAEGE_SQL = "SELECT id FROM provisioning_job WHERE tenant_id = $1 AND id = ANY($2)";

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { id: string }[] }>;
}

interface Neuanlage {
  tenantId: string;
  numbers: Nummer[];
  provisioningJobs: Auftrag[];
}

interface Schreiber {
  nummernSchreiber: NummernSchreiber;
  auftraegeSchreiber: AuftraegeSchreiber;
}

interface Committet {
  nummern: Set<string>;
  auftraege: Set<string>;
}

const idsVon = ({ rows }: { rows: { id: string }[] }): Set<string> => new Set(rows.map(({ id }) => id));

export async function neuanlageCommittet(
  client: Client,
  tenantId: string,
  ids: { nummernIds: string[]; auftragsIds: string[] },
): Promise<Committet> {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const nummern = idsVon(await client.query(NUMMERN_SQL, [tenantId, ids.nummernIds]));
    const auftraege = idsVon(await client.query(AUFTRAEGE_SQL, [tenantId, ids.auftragsIds]));
    await client.query("COMMIT");
    return { nummern, auftraege };
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw fehler;
  }
}

export async function committeteNeuanlageBehalten(
  client: Client,
  { tenantId, numbers, provisioningJobs }: Neuanlage,
  { nummernSchreiber, auftraegeSchreiber }: Schreiber,
): Promise<void> {
  const neueNummern = numbers.filter(nummernSchreiber.istNeu);
  const neueAuftraege = provisioningJobs.filter(auftraegeSchreiber.istNeu);
  const committet = await neuanlageCommittet(client, tenantId, {
    nummernIds: neueNummern.map(({ id }) => id),
    auftragsIds: neueAuftraege.map(({ id }) => id),
  });
  for (const nummer of neueNummern.filter(({ id }) => committet.nummern.has(id))) nummernSchreiber.alsGelesen(nummer);
  for (const zeile of neueAuftraege.filter(({ id }) => committet.auftraege.has(id))) auftraegeSchreiber.alsGelesen(zeile);
}
