import { BOOTSTRAP_TENANT_ID, type Mandant } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";

const ANLEGEN_SQL = "INSERT INTO tenant (id, status) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING";

export async function mandantAnlegen(client: Verbindung, { id, status }: Pick<Mandant, "id" | "status">): Promise<void> {
  await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [BOOTSTRAP_TENANT_ID]);
  await client.query(ANLEGEN_SQL, [id, status]);
}
