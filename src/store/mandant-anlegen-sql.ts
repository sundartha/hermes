import { BOOTSTRAP_TENANT_ID } from "../begriffe/eingang.ts";
import type { Mandant } from "./zustand/mandant.ts";

const ERSTER_PLATZHALTER = 1;

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<{ rows: unknown[] }>;
}

export interface MandantAnleger {
  anlegen: (client: Client, mandant: Mandant) => Promise<void>;
}

export function macheMandantAnleger(spalteJeFeld: Record<string, string>): MandantAnleger {
  const felder = Object.keys(spalteJeFeld);
  const spalten = ["id", "status", ...Object.values(spalteJeFeld)];
  const platzhalter = spalten.map((_spalte, index) => `$${String(index + ERSTER_PLATZHALTER)}`);
  const sql = `INSERT INTO tenant (${spalten.join(", ")})
    VALUES (${platzhalter.join(", ")})
    ON CONFLICT (id) DO NOTHING`;

  return {
    async anlegen(client, mandant) {
      await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [BOOTSTRAP_TENANT_ID]);
      const werte: Record<string, unknown> = { ...mandant };
      await client.query(sql, [mandant.id, mandant.status, ...felder.map((feld) => werte[feld] ?? null)]);
    },
  };
}
