import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import type { Mandant } from "./zustand/mandant.ts";

const ERSTER_PLATZHALTER = 1;

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<{ rows: { id: string }[] }>;
}

export interface MandantAnleger {
  zuruecksetzen: (kennungen: Iterable<string>) => void;
  alsBekannt: (kennung: string) => void;
  anlegen: (client: Client, mandanten: Mandant[]) => Promise<string[]>;
}

const wertFuerSpalte = (wert: unknown): unknown => {
  if (wert === undefined) return null;
  return typeof wert === "object" && wert !== null ? JSON.stringify(wert) : wert;
};

export function macheMandantAnleger(spalteJeFeld: Record<string, string>): MandantAnleger {
  const felder = Object.keys(spalteJeFeld);
  const spalten = ["id", "status", ...Object.values(spalteJeFeld)];
  const platzhalter = spalten.map((_spalte, index) => `$${String(index + ERSTER_PLATZHALTER)}`);
  const sql = `INSERT INTO tenant (${spalten.join(", ")})
    VALUES (${platzhalter.join(", ")})
    ON CONFLICT (id) DO NOTHING`;

  const bekannt = new Set<string>();

  return {
    zuruecksetzen(kennungen) {
      bekannt.clear();
      for (const kennung of kennungen) bekannt.add(kennung);
    },
    alsBekannt(kennung) {
      bekannt.add(kennung);
    },
    async anlegen(client, mandanten) {
      const neu = mandanten.filter(({ id }) => !bekannt.has(id));
      if (neu.length === 0) return [];
      await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [BOOTSTRAP_TENANT_ID]);
      const { rows } = await client.query(`SELECT id FROM tenant`, []);
      const vorhanden = new Set(rows.map((zeile) => zeile.id));
      const angelegt: string[] = [];
      for (const mandant of neu) {
        if (!vorhanden.has(mandant.id)) {
          const werte = felder.map((feld) => wertFuerSpalte(mandant[feld]));
          await client.query(sql, [mandant.id, mandant.status, ...werte]);
        }
        angelegt.push(mandant.id);
      }
      return angelegt;
    },
  };
}
