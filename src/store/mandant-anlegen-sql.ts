import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import type { Mandant } from "./zustand/mandant.ts";

const ERSTER_PLATZHALTER = 1;

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<{ rows: { id: string }[] }>;
}

export interface MandantAnleger {
  anlegen: (client: Client, mandanten: Mandant[]) => Promise<void>;
}

export function macheMandantAnleger(spalteJeFeld: Record<string, string>): MandantAnleger {
  const felder = Object.keys(spalteJeFeld);
  const spalten = ["id", "status", ...Object.values(spalteJeFeld)];
  const platzhalter = spalten.map((_spalte, index) => `$${String(index + ERSTER_PLATZHALTER)}`);
  const sql = `INSERT INTO tenant (${spalten.join(", ")})
    VALUES (${platzhalter.join(", ")})
    ON CONFLICT (id) DO NOTHING`;

  return {
    async anlegen(client, mandanten) {
      if (mandanten.length === 0) return;
      await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [BOOTSTRAP_TENANT_ID]);
      const kennungen = mandanten.map(({ id }) => id);
      const { rows } = await client.query(`SELECT id FROM tenant WHERE id = ANY($1)`, [kennungen]);
      const vorhanden = new Set(rows.map((zeile) => zeile.id));
      for (const mandant of mandanten) {
        if (vorhanden.has(mandant.id)) continue;
        const werte = felder.map((feld) => mandant[feld] ?? null);
        await client.query(sql, [mandant.id, mandant.status, ...werte]);
      }
    },
  };
}
