import { KAUF_ANSPRUCH_MS } from "../begriffe/eingang.ts";
import type { Laeufer, Verbindung } from "../kundendaten/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.js";
import { MS_PER_SECOND } from "../utils/eingang.ts";

export const BEANSPRUCHEN_SQL = `
  UPDATE number SET kauf_lauf = $3, kauf_anspruch_bis = now() + make_interval(secs => $4)
  WHERE tenant_id = $1 AND id = $2 AND status = 'provisioning'
    AND (kauf_anspruch_bis IS NULL OR kauf_anspruch_bis < now())`;
const FREIGEBEN_SQL = `
  UPDATE number SET kauf_lauf = NULL, kauf_anspruch_bis = NULL
  WHERE tenant_id = $1 AND id = $2 AND kauf_lauf = $3`;

export interface KaufAnspruchEingabe {
  tenantId: string;
  numberId: string;
  lauf: string;
}

export interface KaufAnspruch {
  kaufBeanspruchen: (eingabe: KaufAnspruchEingabe) => Promise<boolean>;
  kaufFreigeben: (eingabe: KaufAnspruchEingabe) => Promise<void>;
}

export function inTransaktion<T>(schreibend: Laeufer, tenantId: string, arbeit: (client: Verbindung) => Promise<T>): Promise<T> {
  return schreibend.withClient((client) => imMandantenArbeit(client, { tenantId }, arbeit));
}

export async function anspruchSetzen(client: Verbindung, { tenantId, numberId, lauf }: KaufAnspruchEingabe): Promise<boolean> {
  const { rowCount } = await client.query(BEANSPRUCHEN_SQL, [tenantId, numberId, lauf, KAUF_ANSPRUCH_MS / MS_PER_SECOND]);
  return rowCount === 1;
}

export function macheNummernkaufAnspruch(schreibend: Laeufer): KaufAnspruch {
  return {
    kaufBeanspruchen: (eingabe) => inTransaktion(schreibend, eingabe.tenantId, (client) => anspruchSetzen(client, eingabe)),
    kaufFreigeben: async ({ tenantId, numberId, lauf }) => {
      await inTransaktion(schreibend, tenantId, (client) => client.query(FREIGEBEN_SQL, [tenantId, numberId, lauf]));
    },
  };
}
