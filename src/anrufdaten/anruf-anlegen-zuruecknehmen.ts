import { type GespeicherterAnruf, NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.ts";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";
import type { Laeufer } from "./typen.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId">;

const ZURUECKNEHMEN_SQL = `UPDATE call SET status = 'failed', ended_at = $2 WHERE id = $1 AND status = 'active'`;
const ZURUECKNEHMEN_FEHLER = "[pg] Anruf nach gescheitertem Anlegen nicht auf failed gesetzt:";

export function macheAnrufAnlegenZuruecknehmen(schreiber: Laeufer) {
  return async (anruf: Anruf): Promise<void> => {
    try {
      await schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId: anruf.tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => client.query(ZURUECKNEHMEN_SQL, [anruf.id, jetztDatum().toISOString()])),
      );
    } catch (fehler) {
      console.error(ZURUECKNEHMEN_FEHLER, fehlerText(fehler));
    }
  };
}
