import { z } from "zod";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import { kaufBestaetigenUndSitzungenBeenden } from "./konten-ablage.ts";

const unbestaetigtSql = (mandant: string): string =>
  `EXISTS (SELECT 1 FROM account k WHERE k.tenant_id = ${mandant} AND k.kauf_unbestaetigt) AS unbestaetigt`;
const KONTO_SQL = `SELECT a.tenant_id, ${unbestaetigtSql("a.tenant_id")} FROM account a WHERE a.sub = $1 LIMIT 1`;
const KUNDE_SQL = `SELECT t.id AS tenant_id, ${unbestaetigtSql("t.id")} FROM tenant t WHERE t.idp_subject = $1 ORDER BY t.id LIMIT 1`;

const ZUORDNUNGEN = z.array(z.object({ tenant_id: z.string(), unbestaetigt: z.boolean() }));

export type MandantZuAnmeldung = (sub: string, optionen?: { geprueft?: boolean }) => Promise<string | null>;

export function makeMandantZuAnmeldung({ lesend, schreibend }: { lesend: Laeufer; schreibend: Laeufer }): MandantZuAnmeldung {
  return async function mandantZuAnmeldung(sub, { geprueft = false } = {}) {
    const { rows } = await lesend.withClient(async (client) => {
      const konto = await client.query(KONTO_SQL, [sub]);
      return konto.rows.length > 0 ? konto : client.query(KUNDE_SQL, [sub]);
    });
    const [zuordnung] = ZUORDNUNGEN.parse(rows);
    if (!zuordnung) return null;
    const { tenant_id: tenantId, unbestaetigt } = zuordnung;
    if (geprueft && unbestaetigt) {
      await schreibend.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => kaufBestaetigenUndSitzungenBeenden(client, tenantId)),
      );
    }
    return tenantId;
  };
}
