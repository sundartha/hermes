import { z } from "zod";

import { PROVISIONING_JOB_STATUS } from "../begriffe/eingang.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";

const KUNDE_ZUR_NUMMER_SQL = `SELECT tenant_id FROM number WHERE e164 = $1`;
const NUMMER_VORHANDEN_SQL = `SELECT 1 FROM number LIMIT 1`;
const KUNDEN_MIT_OFFENEM_AUFTRAG_SQL = `SELECT DISTINCT tenant_id FROM provisioning_job WHERE status = '${PROVISIONING_JOB_STATUS.QUEUED}' ORDER BY tenant_id`;
const KUNDEN = z.array(z.object({ tenant_id: z.string() }));

export async function kundeZurNummer(lesend: Laeufer, e164: string, fristMs: number): Promise<string | undefined> {
  const [zeile] = KUNDEN.parse(await liesUeberAlleKunden(lesend, KUNDE_ZUR_NUMMER_SQL, { werte: [e164], fristMs }));
  return zeile?.tenant_id;
}

export async function nummernVorhanden(lesend: Laeufer): Promise<boolean> {
  return (await liesUeberAlleKunden(lesend, NUMMER_VORHANDEN_SQL)).length > 0;
}

export async function kundenMitOffenemAuftrag(lesend: Laeufer): Promise<string[]> {
  return KUNDEN.parse(await liesUeberAlleKunden(lesend, KUNDEN_MIT_OFFENEM_AUFTRAG_SQL)).map((zeile) => zeile.tenant_id);
}
