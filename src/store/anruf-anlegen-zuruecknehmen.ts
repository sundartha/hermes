import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

interface Abfrage {
  query: (text: string, werte: unknown[]) => Promise<unknown>;
}

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId">;

type Verbindung = (arbeit: (client: Abfrage) => Promise<unknown>) => Promise<unknown>;

interface Runner {
  withClient: Verbindung;
}

const ZURUECKNEHMEN_SQL = `UPDATE call SET status = 'failed', ended_at = $2 WHERE id = $1 AND status = 'active'`;
const ZURUECKNEHMEN_FEHLER = "[pg] Anruf nach gescheitertem Anlegen nicht auf failed gesetzt:";

export function macheAnrufAnlegenZuruecknehmen(runner: Runner) {
  return async (anruf: Anruf): Promise<void> => {
    try {
      await runner.withClient((client) =>
        inMandantTransaktion(client, anruf.tenantId, () => client.query(ZURUECKNEHMEN_SQL, [anruf.id, jetztDatum().toISOString()])),
      );
    } catch (fehler) {
      console.error(ZURUECKNEHMEN_FEHLER, fehlerText(fehler));
    }
  };
}
