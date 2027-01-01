import { z } from "zod";

import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import type { Laeufer } from "./fristen-sql.ts";

const KUNDE_DER_LEITUNG_SQL = "SELECT leitung, tenant_id FROM leitung_auflegen WHERE leitung = $1";
const KUNDEN = z.array(z.object({ tenant_id: z.string() }));

export async function kundeDerLeitung(lesend: Laeufer, leitung: string): Promise<string | undefined> {
  const [zeile] = KUNDEN.parse(await liesUeberAlleKunden(lesend, KUNDE_DER_LEITUNG_SQL, { werte: [leitung] }));
  return zeile?.tenant_id;
}
