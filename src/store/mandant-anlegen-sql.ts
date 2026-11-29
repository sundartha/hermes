import type { Mandant } from "./zustand/mandant.ts";

const ERSTER_PLATZHALTER = 1;

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<unknown>;
}

export interface MandantAnleger {
  zuruecksetzen: (kennungen: Iterable<string>) => void;
  alsBekannt: (kennung: string) => void;
  anlegen: (client: Client, mandanten: Mandant[]) => Promise<void>;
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
      for (const mandant of mandanten.filter(({ id }) => !bekannt.has(id))) {
        const werte = felder.map((feld) => wertFuerSpalte(mandant[feld]));
        await client.query(sql, [mandant.id, mandant.status, ...werte]);
        bekannt.add(mandant.id);
      }
    },
  };
}
