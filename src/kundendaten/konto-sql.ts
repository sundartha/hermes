import { TENANT_STATUS, type GespeicherterKunde } from "../begriffe/eingang.ts";
import type { Verbindung } from "./verbindung.ts";

const KONTO_ANLEGEN_SQL = `INSERT INTO account (sub, tenant_id, email, role, kauf_unbestaetigt)
     VALUES ($1, $2, $3, 'member', $4)
     ON CONFLICT (sub) DO UPDATE SET email = EXCLUDED.email`;
const STRIPE_KUNDE_SQL = `UPDATE tenant SET stripe_customer_id = $2
     WHERE id = $1 AND status <> $3 AND (stripe_customer_id IS NULL OR stripe_customer_id = $2) RETURNING id`;
const EMAIL_SQL = "UPDATE account SET email = $2 WHERE sub = $1";
const KAUF_BESTAETIGEN_SQL =
  "UPDATE account SET kauf_unbestaetigt = false WHERE tenant_id = $1 AND kauf_unbestaetigt RETURNING sub";
const ENTFERNEN_SQL = "DELETE FROM account WHERE sub = $1 RETURNING sub";
const ANMELDUNG_SQL = "UPDATE tenant SET idp_subject = $1 WHERE id = $2 RETURNING id";
const STATUS_SQL = "UPDATE tenant SET status = $1 WHERE id = $2 RETURNING id";
const PAKET_OFFEN_SQL = `UPDATE tenant SET minutenpaket_offen = EXISTS (
  SELECT 1 FROM minutenpaket WHERE tenant_id = $1 AND bezahlt_at IS NULL AND storniert_at IS NULL) WHERE id = $1`;
const ROLLE_SQL = "UPDATE account SET role = $1 WHERE email = $2 RETURNING sub";

interface KontoAngaben {
  sub: string;
  tenantId: string;
  email: string;
  kaufUnbestaetigt?: boolean;
}

async function trifft(client: Verbindung, sql: string, werte: unknown[]): Promise<boolean> {
  return (await client.query(sql, werte)).rows.length > 0;
}

export async function kontoAnlegen(
  client: Verbindung,
  { sub, tenantId, email, kaufUnbestaetigt = false }: KontoAngaben,
): Promise<void> {
  await client.query(KONTO_ANLEGEN_SQL, [sub, tenantId, email, kaufUnbestaetigt]);
}

export function stripeKundeEintragen(
  client: Verbindung,
  { tenantId, stripeKunde }: { tenantId: string; stripeKunde: string },
): Promise<boolean> {
  return trifft(client, STRIPE_KUNDE_SQL, [tenantId, stripeKunde, TENANT_STATUS.CLOSED]);
}

export async function kontoEmailSetzen(client: Verbindung, { sub, email }: Pick<KontoAngaben, "sub" | "email">): Promise<void> {
  await client.query(EMAIL_SQL, [sub, email]);
}

export function kaufBestaetigen(client: Verbindung, tenantId: string): Promise<boolean> {
  return trifft(client, KAUF_BESTAETIGEN_SQL, [tenantId]);
}

export function kontoEntfernen(client: Verbindung, sub: string): Promise<boolean> {
  return trifft(client, ENTFERNEN_SQL, [sub]);
}

export function anmeldungHinterlegen(
  client: Verbindung,
  { tenantId, sub }: Pick<KontoAngaben, "tenantId" | "sub">,
): Promise<boolean> {
  return trifft(client, ANMELDUNG_SQL, [sub, tenantId]);
}

export function kundenstatusSetzen(
  client: Verbindung,
  { tenantId, status }: { tenantId: string; status: GespeicherterKunde["status"] },
): Promise<boolean> {
  return trifft(client, STATUS_SQL, [status, tenantId]);
}

export async function offenesMinutenpaketVermerken(client: Verbindung, tenantId: string): Promise<void> {
  await client.query(PAKET_OFFEN_SQL, [tenantId]);
}

export function kontoRolleSetzen(client: Verbindung, { email, role }: { email: string; role: string }): Promise<boolean> {
  return trifft(client, ROLLE_SQL, [role, email]);
}
