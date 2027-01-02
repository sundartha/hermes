import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import { EIGENE_KENNUNG } from "./eigene-kennung.ts";
import type { Laeufer } from "./typen.ts";

const UEBERNEHMEN_SQL = `
  UPDATE call SET instanz = $1
  WHERE tenant_id = $2 AND id = $3 AND status = 'active' AND instanz IS NOT DISTINCT FROM $4`;

interface Uebernahme extends Pick<GespeicherterAnruf, "tenantId"> {
  callId: string;
  alt?: string | null;
}

export const macheAnrufUebernehmen =
  (schreiber: Laeufer) =>
  ({ callId, tenantId, alt }: Uebernahme): Promise<boolean> =>
    schreiber.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => {
        const { rowCount } = await client.query(UEBERNEHMEN_SQL, [EIGENE_KENNUNG, tenantId, callId, alt ?? null]);
        return rowCount === 1;
      }),
    );
