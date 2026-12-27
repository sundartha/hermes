const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

export type Verwerfen = (fehler: unknown) => void;

interface Mandant {
  tenantId: string;
  verwerfen?: Verwerfen;
}

export async function inTransaktion<Ergebnis>(
  client: Verbindung,
  verwerfen: Verwerfen | undefined,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  await client.query("BEGIN");
  try {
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
  { tenantId, verwerfen }: Mandant,
  arbeit: (client: Verbindungsart) => Promise<Ergebnis>,
): Promise<Ergebnis> {
  return inTransaktion(client, verwerfen, async () => {
    await client.query(KONTEXT_SQL, [tenantId]);
    return arbeit(client);
  });
}
