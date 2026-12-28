import { alsSchritt, angeschlossen, offenerSchritt, type Verbindung, type Verwerfen } from "./arbeitsschritt.ts";
import { anschluss } from "./arbeitsschritt-regeln.ts";

export type { Verwerfen };

const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const FRIST_SQL = "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)";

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
  const offen = offenerSchritt(client);
  if (offen?.kunde === tenantId) return;
  const { art, kunde } = anschluss({ offen, kunde: tenantId });
  if (art === "fremder Kunde") {
    await angeschlossen(client, () => Promise.reject(new Error("Aufruf fuer einen anderen Kunden als den des offenen Arbeitsschritts")));
  }
  if (offen) offen.kunde = kunde;
  await client.query(KONTEXT_SQL, [tenantId]);
}

async function fristSetzen(client: Verbindung, fristMs: number | undefined): Promise<void> {
  if (fristMs !== undefined) await client.query(FRIST_SQL, [String(fristMs)]);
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
    await fristSetzen(client, fristMs);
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

export async function inTransaktion<Ergebnis>(client: Verbindung, rahmen: Rahmen, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  if (anschluss({ offen: offenerSchritt(client), kunde: null }).art === "neu") {
    return ausfuehren(client, rahmen, () => alsSchritt(client, arbeit));
  }
  return angeschlossen(client, async () => {
    await fristSetzen(client, rahmen.fristMs);
    return arbeit();
  });
}

export async function inEigenerTransaktion<Ergebnis>(
  client: Verbindung,
  rahmen: EigenerRahmen<Ergebnis>,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  if (offenerSchritt(client)) {
    return angeschlossen(client, () => Promise.reject(new Error(`Im offenen Arbeitsschritt nicht moeglich${grundZusatz(rahmen.grund)}`)));
  }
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
