import { z } from "zod";

import type { macheLaufendeVerbindung } from "./verbindung.ts";

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;

interface Anrufpause {
  lesen: () => Promise<boolean>;
  schreiben: (an: boolean) => Promise<boolean>;
}

const LESEN_SQL = `SELECT an FROM platform_anrufpause WHERE id = 1`;
const SCHREIBEN_SQL = `INSERT INTO platform_anrufpause (id, an) VALUES (1, $1)
  ON CONFLICT (id) DO UPDATE SET an = EXCLUDED.an`;

const ZEILEN = z.array(z.object({ an: z.boolean() }));

export function macheAnrufpauseSql({ runner, schreiber = runner }: { runner: Laeufer; schreiber?: Laeufer }): Anrufpause {
  return {
    lesen: () =>
      runner.withClient(async (client) => {
        const { rows } = await client.query(LESEN_SQL);
        const [zeile] = ZEILEN.parse(rows);
        return zeile?.an === true;
      }),
    schreiben: (an) =>
      schreiber.withClient(async (client) => {
        await client.query(SCHREIBEN_SQL, [an]);
        return an;
      }),
  };
}
