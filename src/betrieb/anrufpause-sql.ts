import { z } from "zod";

import type { Laeufer } from "../kundendaten/eingang.ts";

interface Anrufpause {
  lesen: () => Promise<boolean>;
  schreiben: (an: boolean) => Promise<boolean>;
}

const LESEN_SQL = `SELECT an FROM platform_anrufpause WHERE id = 1`;
const SCHREIBEN_SQL = `INSERT INTO platform_anrufpause (id, an) VALUES (1, $1)
  ON CONFLICT (id) DO UPDATE SET an = EXCLUDED.an`;

const ZEILEN = z.array(z.object({ an: z.boolean() }));

export function macheAnrufpauseSql({ lesend, schreibend }: { lesend: Laeufer; schreibend: Laeufer }): Anrufpause {
  return {
    lesen: () =>
      lesend.withClient(async (client) => {
        const { rows } = await client.query(LESEN_SQL);
        const [zeile] = ZEILEN.parse(rows);
        return zeile?.an === true;
      }),
    schreiben: (an) =>
      schreibend.withClient(async (client) => {
        await client.query(SCHREIBEN_SQL, [an]);
        return an;
      }),
  };
}
