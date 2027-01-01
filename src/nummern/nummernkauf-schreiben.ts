import { NUMBER_STATUS, type GespeicherteNummer } from "../begriffe/eingang.ts";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { zeileZuNummer } from "./nummern-lesen.ts";
import { inTransaktion } from "./nummernkauf-anspruch.ts";

const PREIS_SQL = `
  UPDATE number SET monthly_cost_cents = $4, country = $5
  WHERE tenant_id = $1 AND id = $2 AND status = '${NUMBER_STATUS.PROVISIONING}' AND kauf_lauf = $3
  RETURNING *`;
const AKTIVIEREN_SQL = `
  UPDATE number SET status = '${NUMBER_STATUS.ACTIVE}', e164 = $3, provider_number_id = $4
  WHERE tenant_id = $1 AND id = $2 AND status = '${NUMBER_STATUS.PROVISIONING}'
  RETURNING *`;
const SCHON_AKTIV_SQL = `
  SELECT * FROM number
  WHERE tenant_id = $1 AND id = $2 AND status = '${NUMBER_STATUS.ACTIVE}' AND provider_number_id = $3`;
const SCHEITERN_SQL = `
  UPDATE number SET status = '${NUMBER_STATUS.FAILED}', kauf_aufgegeben_at = $4
  WHERE tenant_id = $1 AND id = $2 AND status = '${NUMBER_STATUS.PROVISIONING}' AND kauf_lauf = $3
  RETURNING *`;

interface Ziel {
  tenantId: string;
  numberId: string;
}

interface PreisEingabe extends Ziel {
  lauf: string;
  cents: number | null;
  land: string;
}

interface AktivierEingabe extends Ziel {
  e164: string;
  providerNumberId: string;
}

interface ScheiterEingabe extends Ziel {
  lauf: string;
  aufgegebenAm: string | null;
}

export interface NummernkaufSchreiben {
  preisMerken: (eingabe: PreisEingabe) => Promise<GespeicherteNummer | null>;
  nummerAktivieren: (eingabe: AktivierEingabe) => Promise<GespeicherteNummer>;
  nummerScheitern: (eingabe: ScheiterEingabe) => Promise<GespeicherteNummer | null>;
}

export function macheNummernkaufSchreiben(schreibend: Laeufer): NummernkaufSchreiben {
  const ersteNummer = async (tenantId: string, sql: string, werte: unknown[]): Promise<GespeicherteNummer | null> => {
    const { rows } = await inTransaktion(schreibend, tenantId, (client) => client.query(sql, [tenantId, ...werte]));
    return rows[0] ? zeileZuNummer(rows[0]) : null;
  };
  return {
    preisMerken: ({ tenantId, numberId, lauf, cents, land }) => ersteNummer(tenantId, PREIS_SQL, [numberId, lauf, cents, land]),
    nummerAktivieren: async ({ tenantId, numberId, e164, providerNumberId }) => {
      const nummer =
        (await ersteNummer(tenantId, AKTIVIEREN_SQL, [numberId, e164, providerNumberId])) ??
        (await ersteNummer(tenantId, SCHON_AKTIV_SQL, [numberId, providerNumberId]));
      if (!nummer) throw new Error(`nummerAktivieren: Nummer ${numberId} ist nicht mehr in Einrichtung`);
      return nummer;
    },
    nummerScheitern: ({ tenantId, numberId, lauf, aufgegebenAm }) =>
      ersteNummer(tenantId, SCHEITERN_SQL, [numberId, lauf, aufgegebenAm]),
  };
}
