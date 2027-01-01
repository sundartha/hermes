import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden, type Leser } from "../db/ueber-alle-kunden.ts";
import { PROVISIONING_JOB_STATUS, type GespeicherteNummer, type Nummernauftrag } from "../begriffe/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

export const AUFTRAG_SPALTEN = "id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at, instanz";
const KUNDEN_MIT_OFFENEM_AUFTRAG_SQL = `SELECT DISTINCT tenant_id FROM provisioning_job WHERE status = '${PROVISIONING_JOB_STATUS.QUEUED}' ORDER BY tenant_id`;
const OFFENE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 AND status = $2 ORDER BY id`;
const NUMMERN_ZU_AUFTRAEGEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = ANY($2)`;

interface AuftragZeile {
  id: string;
  tenant_id: string;
  number_id: string;
  kind: string;
  status: string;
  idempotency_key: string;
  attempts: number;
  last_error: string | null;
  created_at: Date | string;
  instanz: string | null;
}

type Client = Leser<AuftragZeile>;
export type Laeufer = Runner<[client: Client]>;
type ZeileZuNummer = (zeile: unknown) => GespeicherteNummer;

export interface OffenerAuftrag {
  job: Nummernauftrag;
  nummer: GespeicherteNummer | null;
  instanz: string | null;
}

interface Auswahl {
  mandanten: Pick<AuftragZeile, "tenant_id">[];
  zeileZuNummer: ZeileZuNummer;
}

export function alsAuftrag(zeile: AuftragZeile): Nummernauftrag {
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    numberId: zeile.number_id,
    kind: zeile.kind,
    status: zeile.status,
    idempotencyKey: zeile.idempotency_key,
    attempts: zeile.attempts,
    lastError: zeile.last_error ?? null,
    createdAt: zeile.created_at instanceof Date ? zeile.created_at.toISOString() : zeile.created_at,
  };
}

async function auftraegeDerKundenLesen(client: Client, { mandanten, zeileZuNummer }: Auswahl): Promise<OffenerAuftrag[]> {
  const gefunden: OffenerAuftrag[] = [];
  for (const { tenant_id: id } of mandanten) {
    const { auftraege, nummern } = await imMandantenArbeit(client, { tenantId: id }, async () => {
      const { rows } = await client.query(OFFENE_SQL, [id, PROVISIONING_JOB_STATUS.QUEUED]);
      const zugehoerige = rows.length
        ? (await client.query(NUMMERN_ZU_AUFTRAEGEN_SQL, [id, rows.map((zeile) => zeile.number_id)])).rows
        : [];
      return { auftraege: rows, nummern: zugehoerige };
    });
    for (const zeile of auftraege) {
      const nummer = nummern.find((eine) => eine.id === zeile.number_id);
      gefunden.push({ job: alsAuftrag(zeile), nummer: nummer ? zeileZuNummer(nummer) : null, instanz: zeile.instanz ?? null });
    }
  }
  return gefunden;
}

export async function offeneLesen(runner: Laeufer, zeileZuNummer: ZeileZuNummer): Promise<OffenerAuftrag[]> {
  const mandanten = await liesUeberAlleKunden(runner, KUNDEN_MIT_OFFENEM_AUFTRAG_SQL);
  if (mandanten.length === 0) return [];
  return runner.withClient((client) => auftraegeDerKundenLesen(client, { mandanten, zeileZuNummer }));
}
