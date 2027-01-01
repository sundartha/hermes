import { imMandantenArbeit, type schreibVerbindung } from "../store/eingang.js";

type Laeufer = typeof schreibVerbindung;

interface HandyVerbinden {
  handyFensterOeffnen: (tenantId: string) => Promise<void>;
  handyAnruferMerken: (tenantId: string, anrufer: string) => Promise<boolean>;
  handyBestaetigen: (tenantId: string, nummer: unknown) => Promise<boolean>;
  privateNummerLoeschen: (tenantId: string) => Promise<number>;
}

const HANDY_FENSTER_OEFFNEN_SQL = `UPDATE tenant SET handy_fenster_bis = now() + interval '10 minutes', handy_anrufer = NULL
  WHERE id = $1`;
const HANDY_ANRUFER_MERKEN_SQL = `UPDATE tenant SET handy_anrufer = $2
  WHERE id = $1 AND handy_fenster_bis > now()
    AND (handy_anrufer IS NULL OR handy_anrufer IN ('', $2))
  RETURNING id`;
const HANDY_BESTAETIGEN_SQL = `UPDATE tenant SET private_number = handy_anrufer, handy_fenster_bis = NULL, handy_anrufer = NULL
  WHERE id = $1 AND handy_fenster_bis > now() AND handy_anrufer = $2 AND handy_anrufer <> ''
  RETURNING id`;
const NUMMER_LOESCHEN_SQL = `UPDATE tenant SET private_number = NULL, handy_fenster_bis = NULL, handy_anrufer = NULL
  WHERE id = $1 AND (private_number IS NOT NULL OR handy_fenster_bis IS NOT NULL OR handy_anrufer IS NOT NULL) RETURNING id`;

export function macheHandyVerbinden(schreibend: Laeufer): HandyVerbinden {
  async function geaenderteZeilen(tenantId: string, sql: string, werte: unknown[]): Promise<number> {
    const { rows } = await schreibend.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, () => client.query(sql, [tenantId, ...werte])),
    );
    return rows.length;
  }

  return {
    handyFensterOeffnen: async (tenantId) => {
      await geaenderteZeilen(tenantId, HANDY_FENSTER_OEFFNEN_SQL, []);
    },
    handyAnruferMerken: async (tenantId, anrufer) => (await geaenderteZeilen(tenantId, HANDY_ANRUFER_MERKEN_SQL, [anrufer])) > 0,
    handyBestaetigen: async (tenantId, nummer) =>
      (await geaenderteZeilen(tenantId, HANDY_BESTAETIGEN_SQL, [typeof nummer === "string" ? nummer : null])) > 0,
    privateNummerLoeschen: (tenantId) => geaenderteZeilen(tenantId, NUMMER_LOESCHEN_SQL, []),
  };
}
