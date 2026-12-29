import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { PROVISIONING_JOB_STATUS } from "../begriffe/eingang.ts";

export const AUFTRAG_SPALTEN = "id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at, instanz";
const KUNDEN_MIT_OFFENEM_AUFTRAG_SQL = `SELECT DISTINCT tenant_id FROM provisioning_job WHERE status = '${PROVISIONING_JOB_STATUS.QUEUED}' ORDER BY tenant_id`;
const OFFENE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 AND status = $2 ORDER BY id`;
const NUMMERN_ZU_AUFTRAEGEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = ANY($2)`;

export function alsAuftrag(zeile) {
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

async function auftraegeDerKundenLesen(client, { mandanten, zeileZuNummer, verwerfen }) {
  const gefunden = [];
  for (const { tenant_id: id } of mandanten) {
    const { auftraege, nummern } = await imMandantenArbeit(client, { tenantId: id, verwerfen }, async () => {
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

export async function offeneLesen(runner, zeileZuNummer) {
  const mandanten = await liesUeberAlleKunden(runner, KUNDEN_MIT_OFFENEM_AUFTRAG_SQL);
  if (mandanten.length === 0) return [];
  return runner.withClient((client, verwerfen) => auftraegeDerKundenLesen(client, { mandanten, zeileZuNummer, verwerfen }));
}
