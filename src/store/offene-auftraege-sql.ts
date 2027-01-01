import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { PROVISIONING_JOB_STATUS, type GespeicherteNummer, type Nummernauftrag } from "../begriffe/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

export const AUFTRAG_SPALTEN = "id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at, instanz";
const KUNDEN_MIT_OFFENEM_AUFTRAG_SQL = `SELECT DISTINCT tenant_id FROM provisioning_job WHERE status = '${PROVISIONING_JOB_STATUS.QUEUED}' ORDER BY tenant_id`;
const OFFENE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 AND status = $2 ORDER BY id`;
const NUMMERN_ZU_AUFTRAEGEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = ANY($2)`;

export const ZEITPUNKT = z.union([z.date().transform((zeit) => zeit.toISOString()), z.string()]);
const KUNDEN = z.array(z.object({ tenant_id: z.string() }));
const AUFTRAG = z.object({
  id: z.string(),
  tenant_id: z.string(),
  number_id: z.string(),
  kind: z.string(),
  status: z.string(),
  idempotency_key: z.string(),
  attempts: z.number(),
  last_error: z.string().nullable(),
  created_at: ZEITPUNKT,
});
const INSTANZ = z.object({ instanz: z.string().nullable() });

export type Laeufer = Runner<[client: Verbindung]>;
type ZeileZuNummer = (zeile: unknown) => GespeicherteNummer;

export interface OffenerAuftrag {
  job: Nummernauftrag;
  nummer: GespeicherteNummer | null;
  instanz: string | null;
}

export function alsAuftrag(gelesen: unknown): Nummernauftrag {
  const zeile = AUFTRAG.parse(gelesen);
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    numberId: zeile.number_id,
    kind: zeile.kind,
    status: zeile.status,
    idempotencyKey: zeile.idempotency_key,
    attempts: zeile.attempts,
    lastError: zeile.last_error,
    createdAt: zeile.created_at,
  };
}

async function auftraegeDesKundenLesen(client: Verbindung, tenantId: string, zeileZuNummer: ZeileZuNummer): Promise<OffenerAuftrag[]> {
  const { rows } = await client.query(OFFENE_SQL, [tenantId, PROVISIONING_JOB_STATUS.QUEUED]);
  if (rows.length === 0) return [];
  const auftraege = rows.map((zeile) => ({ job: alsAuftrag(zeile), instanz: INSTANZ.parse(zeile).instanz }));
  const nummern = (await client.query(NUMMERN_ZU_AUFTRAEGEN_SQL, [tenantId, auftraege.map(({ job }) => job.numberId)])).rows.map(zeileZuNummer);
  return auftraege.map(({ job, instanz }) => ({ job, nummer: nummern.find(({ id }) => id === job.numberId) ?? null, instanz }));
}

export async function offeneLesen(runner: Laeufer, zeileZuNummer: ZeileZuNummer): Promise<OffenerAuftrag[]> {
  const mandanten = KUNDEN.parse(await liesUeberAlleKunden(runner, KUNDEN_MIT_OFFENEM_AUFTRAG_SQL));
  if (mandanten.length === 0) return [];
  return runner.withClient(async (client) => {
    const gefunden: OffenerAuftrag[] = [];
    for (const { tenant_id: tenantId } of mandanten) {
      gefunden.push(...(await imMandantenArbeit(client, { tenantId }, () => auftraegeDesKundenLesen(client, tenantId, zeileZuNummer))));
    }
    return gefunden;
  });
}
