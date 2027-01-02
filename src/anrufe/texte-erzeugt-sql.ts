import { z } from "zod";

import type { Laeufer } from "./fristen-sql.ts";
import { schluesselVon, type TextAblage } from "./texte-erzeugt.ts";

const ZEILEN = z.array(z.object({ werte: z.record(z.string()) }));

const LESEN_SQL = `SELECT werte FROM texte_erzeugt WHERE bestand = $1 AND sprache = $2 AND schluessel_hash = $3`;
const ABLEGEN_SQL = `INSERT INTO texte_erzeugt (bestand, sprache, schluessel_hash, werte) VALUES ($1, $2, $3, $4::jsonb)
  ON CONFLICT DO NOTHING`;

export function macheTexteErzeugtSql(runner: Laeufer): TextAblage {
  const lesen: TextAblage["lesen"] = async (ort) => {
    const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, schluesselVon(ort)));
    return ZEILEN.parse(rows)[0]?.werte ?? null;
  };
  return {
    lesen,
    ablegen: async (ort, werte) => {
      await runner.withClient((client) => client.query(ABLEGEN_SQL, [...schluesselVon(ort), JSON.stringify(werte)]));
      return (await lesen(ort)) ?? werte;
    },
  };
}
