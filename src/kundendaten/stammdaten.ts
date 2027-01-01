import { z } from "zod";
import { TENANT_STATUS, ownerIdentity, type GespeicherterKunde, type Standort } from "../begriffe/eingang.ts";
import type { Verbindung } from "./verbindung.ts";

const KUNDE_ANLEGEN_SQL = `INSERT INTO tenant (id, status, idp_subject, country, timezone)
     VALUES ($1, '${TENANT_STATUS.SUSPENDED}', $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET idp_subject = EXCLUDED.idp_subject
     RETURNING (xmax = 0) AS neu`;
const KUNDE_ANLEGEN_FALLS_NEU_SQL = "INSERT INTO tenant (id, status) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING";
const ERGAENZEN_SQL = `UPDATE tenant SET
  owner_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $2 ELSE owner_name END,
  first_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $3 ELSE first_name END, country = $4, timezone = $5 WHERE id = $1`;
const ANMELDUNG_FALLS_LEER_SQL = `UPDATE tenant SET idp_subject = COALESCE(idp_subject, $2) WHERE id = $1`;
const ANGELEGT = z.tuple([z.object({ neu: z.boolean() })]);

export type Stammdatenergaenzung = Partial<Record<"firstName" | "lastName" | keyof Standort, unknown>>;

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

export async function kundeAnlegen(client: Verbindung, { id, status }: Pick<GespeicherterKunde, "id" | "status">): Promise<void> {
  await client.query(KUNDE_ANLEGEN_FALLS_NEU_SQL, [id, status]);
}

export async function stammdatenErgaenzen(
  client: Verbindung,
  tenantId: string,
  { firstName, lastName, country, timezone }: Stammdatenergaenzung,
): Promise<void> {
  const neu = ownerIdentity(firstName, lastName);
  await client.query(ERGAENZEN_SQL, [tenantId, neu.ownerName, neu.firstName, country, timezone]);
}

export async function anmeldungSetzenFallsLeer(client: Verbindung, { tenantId, sub }: { tenantId: string; sub: string | null }): Promise<void> {
  await client.query(ANMELDUNG_FALLS_LEER_SQL, [tenantId, sub]);
}
