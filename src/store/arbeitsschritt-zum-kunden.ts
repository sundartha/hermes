import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { NUTZUNG_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { macheLesefrist } from "./lesefrist.ts";
import type { Skriptlaeufer } from "./pg-runner.ts";
import type { Schreibreihe } from "./schreibreihe.ts";
import { mitZeitgrenze } from "./zeitgrenze.ts";

interface Abhaengigkeiten {
  runner: Skriptlaeufer;
  schreibreihe: Schreibreihe;
  einstellungen: Parameters<typeof macheLesefrist>[0];
}

interface Anrufbezug {
  tenantId: string;
  callId?: string | undefined;
}

export type Arbeitsschritt = <Ergebnis>(bezug: Anrufbezug, arbeit: () => Promise<Ergebnis>) => Promise<Ergebnis>;

export function macheArbeitsschritt({ runner, schreibreihe, einstellungen }: Abhaengigkeiten): Arbeitsschritt {
  const { anlegenAbwarten, lesefristMs } = macheLesefrist(einstellungen);

  const zuKunde = <Ergebnis>(tenantId: string, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => arbeit()));

  async function zuAnruf<Ergebnis>({ tenantId, callId }: { tenantId: string; callId: string }, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
    try {
      await anlegenAbwarten(schreibreihe, callId);
      const imSchritt = (client: Verbindung): Promise<Ergebnis> => imMandantenArbeit(client, { tenantId, fristMs: lesefristMs() }, () => arbeit());
      return await mitZeitgrenze(runner, { arbeit: imSchritt, nurFrist: true });
    } catch (err) {
      console.error("[pg] Arbeitsschritt zu einem Anruf fehlgeschlagen:", fehlerText(err));
      throw err;
    }
  }

  return ({ tenantId, callId }, arbeit) => (callId === undefined ? zuKunde(tenantId, arbeit) : zuAnruf({ tenantId, callId }, arbeit));
}
