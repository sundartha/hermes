import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_HOUR } from "../utils/timer.ts";
import { zeitplanImProzess } from "../utils/zeitplan-im-prozess.ts";
import type { Zeitplaner } from "../utils/zeitplan-im-prozess.ts";

interface Verbindung {
  query: (sql: string, werte: number[]) => Promise<{ rows: unknown[] }>;
}

interface Ausfuehrer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

export const SESSION_AUFBEWAHRUNG_TAGE = 30;

const SWEEP_INTERVAL_HOURS = 6;
const SWEEP_INTERVAL_MS = SWEEP_INTERVAL_HOURS * MS_PER_HOUR;

const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM session
  WHERE COALESCE(invalidated_at, expires_at) < now() - make_interval(days => $1)
  RETURNING id`;

async function raeumeSessionsAuf(runner: Ausfuehrer): Promise<number> {
  const { rows } = await runner.withClient((client) =>
    client.query(ABGELAUFENE_LOESCHEN_SQL, [SESSION_AUFBEWAHRUNG_TAGE]),
  );
  if (rows.length > 0)
    console.log(
      `[retention] ${String(rows.length)} Sessions geloescht (aelter als ${String(SESSION_AUFBEWAHRUNG_TAGE)} Tage)`,
    );
  return rows.length;
}

const meldeFehler = (err: unknown): void => {
  console.error("[retention] Session-Aufraeumen fehlgeschlagen:", fehlerText(err));
};

export async function scheduleSessionRetention(runner: Ausfuehrer, zeitplan: Zeitplaner = zeitplanImProzess): Promise<void> {
  const lauf = () => raeumeSessionsAuf(runner);
  void lauf().catch(meldeFehler);
  await zeitplan.plane("session-aufbewahrung", SWEEP_INTERVAL_MS, { lauf, beiFehler: meldeFehler });
}
