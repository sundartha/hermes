import { fehlerText } from "../utils/fehler-text.ts";
import { inMandantTransaktion } from "./nutzung-pg.js";

interface Abfrage {
  query: (text: string, werte: unknown[]) => Promise<unknown>;
}

interface Anruf {
  id: string;
  tenantId: string;
}

type Verbindung = (arbeit: (client: Abfrage) => Promise<unknown>) => Promise<unknown>;

interface Runner {
  withClient: Verbindung;
  ohneHalt?: Verbindung;
}

const ZURUECKNEHMEN_SQL = `UPDATE call SET status = 'failed' WHERE id = $1 AND status = 'active'`;
const ZURUECKNEHMEN_FEHLER = "[pg] Anruf nach gescheitertem Anlegen nicht auf failed gesetzt:";

export function macheAnrufAnlegenZuruecknehmen(runner: Runner) {
  const verbindung = runner.ohneHalt ?? runner.withClient;
  return async (anruf: Anruf): Promise<void> => {
    try {
      await verbindung((client) =>
        inMandantTransaktion(client, anruf.tenantId, () => client.query(ZURUECKNEHMEN_SQL, [anruf.id])),
      );
    } catch (fehler) {
      console.error(ZURUECKNEHMEN_FEHLER, fehlerText(fehler));
    }
  };
}
