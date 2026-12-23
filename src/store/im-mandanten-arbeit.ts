const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

interface Mandant {
  tenantId: string;
  verwerfen?: (fehler: unknown) => void;
}

export async function imMandantenArbeit<Verbindungsart extends Verbindung, Ergebnis>(
  client: Verbindungsart,
  { tenantId, verwerfen }: Mandant,
  arbeit: (client: Verbindungsart) => Promise<Ergebnis>,
): Promise<Ergebnis> {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const ergebnis = await arbeit(client);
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
