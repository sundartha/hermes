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

const AUFTRAG_ZEILE = z.object({
  id: z.string(),
  tenant_id: z.string(),
  number_id: z.string(),
  kind: z.string(),
  status: z.string(),
  idempotency_key: z.string(),
  attempts: z.number(),
  last_error: z.string().nullable(),
  created_at: z.union([z.date(), z.string()]),
  instanz: z.string().nullable(),
});
const AUFTRAEGE = z.array(AUFTRAG_ZEILE);
const KUNDEN = z.array(AUFTRAG_ZEILE.pick({ tenant_id: true }));

export type Laeufer = Runner<[client: Verbindung]>;
type ZeileZuNummer = (zeile: unknown) => GespeicherteNummer;

export interface OffenerAuftrag {
  job: Nummernauftrag;
  nummer: GespeicherteNummer | null;
  instanz: string | null;
}

interface Auswahl {
  mandanten: z.infer<typeof KUNDEN>;
  zeileZuNummer: ZeileZuNummer;
}

function zeileZuAuftrag(zeile: z.infer<typeof AUFTRAG_ZEILE>): Nummernauftrag {
  return {
    id: zeile.id,
    tenantId: zeile.tenant_id,
    numberId: zeile.number_id,
    kind: zeile.kind,
    status: zeile.status,
    idempotencyKey: zeile.idempotency_key,
    attempts: zeile.attempts,
    lastError: zeile.last_error,
    createdAt: zeile.created_at instanceof Date ? zeile.created_at.toISOString() : zeile.created_at,
  };
}

export const alsAuftrag = (gelesen: unknown): Nummernauftrag => zeileZuAuftrag(AUFTRAG_ZEILE.parse(gelesen));

async function auftraegeDerKundenLesen(client: Verbindung, { mandanten, zeileZuNummer }: Auswahl): Promise<OffenerAuftrag[]> {
  const gefunden: OffenerAuftrag[] = [];
  for (const { tenant_id: id } of mandanten) {
    const { auftraege, nummern } = await imMandantenArbeit(client, { tenantId: id }, async () => {
      const zeilen = AUFTRAEGE.parse((await client.query(OFFENE_SQL, [id, PROVISIONING_JOB_STATUS.QUEUED])).rows);
      const zugehoerige = zeilen.length
        ? (await client.query(NUMMERN_ZU_AUFTRAEGEN_SQL, [id, zeilen.map((zeile) => zeile.number_id)])).rows
        : [];
      return { auftraege: zeilen, nummern: zugehoerige.map(zeileZuNummer) };
    });
    for (const zeile of auftraege) {
      const nummer = nummern.find((eine) => eine.id === zeile.number_id) ?? null;
      gefunden.push({ job: zeileZuAuftrag(zeile), nummer, instanz: zeile.instanz });
    }
  }
  return gefunden;
}

export async function offeneLesen(runner: Laeufer, zeileZuNummer: ZeileZuNummer): Promise<OffenerAuftrag[]> {
  const mandanten = KUNDEN.parse(await liesUeberAlleKunden(runner, KUNDEN_MIT_OFFENEM_AUFTRAG_SQL));
  if (mandanten.length === 0) return [];
  return runner.withClient((client) => auftraegeDerKundenLesen(client, { mandanten, zeileZuNummer }));
}
