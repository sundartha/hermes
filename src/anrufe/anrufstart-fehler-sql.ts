import { z } from "zod";

import { sha256Hex } from "../utils/eingang.ts";
import type { Laeufer } from "./fristen-sql.ts";

const GRUENDE = z.array(z.object({ grund: z.string() }));

const ABGELAUFENE_LOESCHEN_SQL = "DELETE FROM anrufstart_fehler WHERE gemeldet_um < now() - interval '1 hour'";
const ABLEGEN_SQL = `INSERT INTO anrufstart_fehler (konversation_hash, grund) VALUES ($1, $2)
  ON CONFLICT (konversation_hash) DO NOTHING`;
const GRUND_SQL = "SELECT grund FROM anrufstart_fehler WHERE konversation_hash = $1";

export interface AnrufstartFehlerAblage {
  ablegen: (meldung: { conversationId: string; grund: string }) => Promise<void>;
  grundZu: (conversationId: string) => Promise<string | null>;
}

export function macheAnrufstartFehlerSql(runner: Laeufer): AnrufstartFehlerAblage {
  return {
    ablegen: ({ conversationId, grund }) =>
      runner.withClient(async (client) => {
        await client.query(ABGELAUFENE_LOESCHEN_SQL);
        await client.query(ABLEGEN_SQL, [sha256Hex(conversationId), grund]);
      }),
    grundZu: (conversationId) =>
      runner.withClient(async (client) => {
        const { rows } = await client.query(GRUND_SQL, [sha256Hex(conversationId)]);
        return GRUENDE.parse(rows)[0]?.grund ?? null;
      }),
  };
}
