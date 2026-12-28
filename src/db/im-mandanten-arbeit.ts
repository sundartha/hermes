const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const FRIST_SQL = "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)";

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

export type Verwerfen = (fehler: unknown) => void;

interface Rahmen {
  verwerfen?: Verwerfen | undefined;
  fristMs?: number | undefined;
}

interface Mandant extends Rahmen {
  tenantId: string;
}

export async function kundeFestlegen(client: Verbindung, tenantId: string): Promise<void> {
  await client.query(KONTEXT_SQL, [tenantId]);
}

export async function inTransaktion<Ergebnis>(
  client: Verbindung,
  { verwerfen, fristMs }: Rahmen,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  await client.query("BEGIN");
  try {
    if (fristMs !== undefined) await client.query(FRIST_SQL, [String(fristMs)]);
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch((rueckFehler: unknown) => {
      console.error("[im-mandanten-arbeit] ROLLBACK fehlgeschlagen, Verbindung wird verworfen:", rueckFehler instanceof Error ? rueckFehler.message : rueckFehler);
      verwerfen?.(rueckFehler);
    });
    throw fehler;
  }
}

export function imMandantenArbeit<Verbindungsart extends Verbindung, Ergebnis>(
  client: Verbindungsart,
  { tenantId, ...rahmen }: Mandant,
  arbeit: (client: Verbindungsart) => Promise<Ergebnis>,
): Promise<Ergebnis> {
  return inTransaktion(client, rahmen, async () => {
    await kundeFestlegen(client, tenantId);
    return arbeit(client);
  });
}
