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

interface EigenerRahmen<Ergebnis> extends Rahmen {
  grund: string;
  speichern?: (ergebnis: Ergebnis) => boolean;
}

interface Mandant extends Rahmen {
  tenantId: string;
}

export async function kundeFestlegen(client: Verbindung, tenantId: string): Promise<void> {
  await client.query(KONTEXT_SQL, [tenantId]);
}

const grundZusatz = (grund: string | undefined): string => (grund ? ` (eigene Transaktion: ${grund})` : "");

const istZurueckgerollt = (antwort: unknown): boolean =>
  typeof antwort === "object" && antwort !== null && "command" in antwort && antwort.command === "ROLLBACK";

async function festschreiben(client: Verbindung, grund: string | undefined): Promise<void> {
  if (istZurueckgerollt(await client.query("COMMIT"))) {
    throw new Error(`Transaktion nicht gespeichert, ein Datenbankfehler darin wurde abgefangen${grundZusatz(grund)}`);
  }
}

async function ausfuehren<Ergebnis>(
  client: Verbindung,
  { verwerfen, fristMs, grund, speichern = () => true }: Rahmen & Partial<EigenerRahmen<Ergebnis>>,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  await client.query("BEGIN");
  try {
    if (fristMs !== undefined) await client.query(FRIST_SQL, [String(fristMs)]);
    const ergebnis = await arbeit();
    if (speichern(ergebnis)) await festschreiben(client, grund);
    else await client.query("ROLLBACK");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch((rueckFehler: unknown) => {
      console.error(`[im-mandanten-arbeit] ROLLBACK fehlgeschlagen, Verbindung wird verworfen${grundZusatz(grund)}:`, rueckFehler instanceof Error ? rueckFehler.message : rueckFehler);
      verwerfen?.(rueckFehler);
    });
    throw fehler;
  }
}

export function inTransaktion<Ergebnis>(client: Verbindung, rahmen: Rahmen, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  return ausfuehren(client, rahmen, arbeit);
}

export function inEigenerTransaktion<Ergebnis>(
  client: Verbindung,
  rahmen: EigenerRahmen<Ergebnis>,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  return ausfuehren(client, rahmen, arbeit);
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
