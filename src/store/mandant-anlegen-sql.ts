import type { GespeicherterKunde } from "../begriffe/eingang.ts";

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<{ rows: unknown[] }>;
}

export async function mandantAnlegen(client: Client, { id, status }: Pick<GespeicherterKunde, "id" | "status">): Promise<void> {
  await client.query("INSERT INTO tenant (id, status) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, status]);
}
