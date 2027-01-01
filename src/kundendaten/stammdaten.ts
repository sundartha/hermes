import { z } from "zod";
import { TENANT_STATUS, type Standort } from "../begriffe/eingang.ts";
import type { Verbindung } from "./verbindung.ts";

const KUNDE_ANLEGEN_SQL = `INSERT INTO tenant (id, status, idp_subject, country, timezone)
     VALUES ($1, '${TENANT_STATUS.SUSPENDED}', $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET idp_subject = EXCLUDED.idp_subject
     RETURNING (xmax = 0) AS neu`;
const ANGELEGT = z.tuple([z.object({ neu: z.boolean() })]);

export const STAMMDATEN_SPALTEN = Object.freeze({
  ownerName: "owner_name",
  firstName: "first_name",
  country: "country",
  timezone: "timezone",
  privateNumber: "private_number",
});

export function standortAus<Wert>(lies: (feld: keyof Standort) => Wert): Record<keyof Standort, Wert> {
  return { country: lies("country"), timezone: lies("timezone") };
}

export const zeitzoneAus = ({ timezone }: Standort): Pick<Standort, "timezone"> => ({ timezone });

export async function kundeZurAnmeldungAnlegen(
  client: Verbindung,
  { tenantId, sub, standort }: { tenantId: string; sub: string; standort: Standort },
): Promise<{ neu: boolean }> {
  const { rows } = await client.query(KUNDE_ANLEGEN_SQL, [tenantId, sub, standort.country, standort.timezone]);
  return ANGELEGT.parse(rows)[0];
}
