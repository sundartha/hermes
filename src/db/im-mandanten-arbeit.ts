import { z } from "zod";
import { geltendeFristMs } from "./antwortfrist.ts";
import { alsSchritt, offenerSchritt, verbindungVerwerfen, type Offen, type Verbindung, type Verwerfen } from "./arbeitsschritt.ts";
import { anschluss, engereFrist, type Fristen } from "./arbeitsschritt-regeln.ts";

export type { Verwerfen };

const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const FRIST_SQL = "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)";
const GELTENDE_FRISTEN_SQL = `SELECT max(setting) FILTER (WHERE name = 'statement_timeout') AS anweisung, max(setting) FILTER (WHERE name = 'lock_timeout') AS sperre
  FROM pg_settings WHERE name IN ('statement_timeout', 'lock_timeout')`;

const FRISTEN = z.object({ anweisung: z.coerce.number(), sperre: z.coerce.number() });
const FRISTEN_ANTWORT = z.object({ rows: z.tuple([FRISTEN]) });

interface Rahmen {
  fristMs?: number | undefined;
}

interface EigenerRahmen<Ergebnis> extends Rahmen {
  grund: string;
  speichern?: ((ergebnis: Ergebnis) => boolean) | undefined;
}

interface Mandant extends Rahmen {
  tenantId: string;
}

export async function kundeFestlegen(client: Verbindung, tenantId: string): Promise<void> {
  const offen = offenerSchritt(client);
  if (offen) {
    const { schritt, anschliessen } = offen;
    if (schritt.kunde === tenantId) return;
    const { art, kunde } = anschluss({ offen: schritt, kunde: tenantId });
    if (art === "fremder Kunde") {
      await anschliessen(() => Promise.reject(new Error("Aufruf fuer einen anderen Kunden als den des offenen Arbeitsschritts")));
    }
    schritt.kunde = kunde;
  }
  await client.query(KONTEXT_SQL, [tenantId]);
}

async function fristenSetzen(client: Verbindung, { anweisung, sperre }: Fristen): Promise<void> {
  await client.query(FRIST_SQL, [String(anweisung), String(sperre)]);
}

async function geltendeFristen(client: Verbindung): Promise<Fristen> {
  return FRISTEN_ANTWORT.parse(await client.query(GELTENDE_FRISTEN_SQL)).rows[0];
}

const gleicheFristen = (fristMs: number): Fristen => ({ anweisung: fristMs, sperre: fristMs });

async function mitEngererFrist<Ergebnis>(
  client: Verbindung,
  { offen, fristMs }: { offen: Offen; fristMs: number },
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  const { schritt } = offen;
  const vorher = schritt.bekannteFristen ?? (await geltendeFristen(client));
  const enger = { anweisung: engereFrist(vorher.anweisung, fristMs), sperre: engereFrist(vorher.sperre, fristMs) };
  if (enger.anweisung === vorher.anweisung && enger.sperre === vorher.sperre) return arbeit();
  await fristenSetzen(client, enger);
  schritt.bekannteFristen = enger;
  const ergebnis = await offen.anschliessen(arbeit);
  await fristenSetzen(client, vorher);
  schritt.bekannteFristen = vorher;
  return ergebnis;
}

const grundZusatz = (grund: string | undefined): string => (grund ? ` (eigene Transaktion: ${grund})` : "");

async function festschreiben(client: Verbindung, grund: string | undefined): Promise<void> {
  const { command } = await client.query("COMMIT");
  if (command === "ROLLBACK") {
    throw new Error(`Transaktion nicht gespeichert, ein Datenbankfehler darin wurde abgefangen${grundZusatz(grund)}`);
  }
}

async function ausfuehren<Ergebnis>(
  client: Verbindung,
  { fristMs, grund, speichern = () => true }: Rahmen & Partial<EigenerRahmen<Ergebnis>>,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  try {
    await client.query("BEGIN");
    if (fristMs !== undefined) await fristenSetzen(client, gleicheFristen(fristMs));
    const ergebnis = await arbeit();
    if (speichern(ergebnis)) await festschreiben(client, grund);
    else await client.query("ROLLBACK");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch((rueckFehler: unknown) => {
      console.error(`[im-mandanten-arbeit] ROLLBACK fehlgeschlagen, Verbindung wird verworfen${grundZusatz(grund)}:`, rueckFehler instanceof Error ? rueckFehler.message : rueckFehler);
      verbindungVerwerfen(client, rueckFehler);
    });
    throw fehler;
  }
}

export async function inTransaktion<Ergebnis>(client: Verbindung, rahmen: Rahmen, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const offen = offenerSchritt(client);
  if (!offen) {
    const eigeneFristMs = geltendeFristMs(rahmen.fristMs);
    const fristen = eigeneFristMs === undefined ? null : gleicheFristen(eigeneFristMs);
    return ausfuehren(client, { fristMs: eigeneFristMs }, () => alsSchritt(client, fristen, arbeit));
  }
  const { fristMs } = rahmen;
  return offen.anschliessen(fristMs === undefined ? arbeit : () => mitEngererFrist(client, { offen, fristMs }, arbeit));
}

export async function inEigenerTransaktion<Ergebnis>(
  client: Verbindung,
  rahmen: EigenerRahmen<Ergebnis>,
  arbeit: () => Promise<Ergebnis>,
): Promise<Ergebnis> {
  const offen = offenerSchritt(client);
  if (offen) {
    return offen.anschliessen(() => Promise.reject(new Error(`Im offenen Arbeitsschritt nicht moeglich${grundZusatz(rahmen.grund)}`)));
  }
  return ausfuehren(client, { ...rahmen, fristMs: geltendeFristMs(rahmen.fristMs) }, arbeit);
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
