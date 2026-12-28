import { imMandantenArbeit, type Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { fehlerText } from "../utils/eingang.ts";

const PORTION = 500;

interface Zeile {
  id: string;
  tenant_id: string;
}

interface Verbindung {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung, verwerfen: Verwerfen) => Promise<T>) => Promise<T>;
}

interface Auftrag {
  name: string;
  suche: string;
  schreiben: string;
  werte?: unknown[];
}

interface Ergebnis {
  kennungen: string[];
  fehler: unknown[];
}

function jeKunde(zeilen: Zeile[]): Map<string, string[]> {
  const kunden = new Map<string, string[]>();
  for (const { id, tenant_id: tenantId } of zeilen) kunden.set(tenantId, [...(kunden.get(tenantId) ?? []), id]);
  return kunden;
}

export async function* faelligeInPortionen(runner: Laeufer, suche: string, werte: unknown[]): AsyncGenerator<Zeile[]> {
  const portionSql = `SELECT id, tenant_id FROM (${suche}) faellig WHERE id > $1 ORDER BY id LIMIT $2`;
  let zeilen: Zeile[];
  let nach = "";
  do {
    zeilen = await liesUeberAlleKunden(runner, portionSql, { werte: [nach, PORTION, ...werte] });
    yield zeilen;
    nach = zeilen.at(-1)?.id ?? nach;
  } while (zeilen.length === PORTION);
}

export async function jeKundeMitFaelligem(
  { runner, schreiber }: { runner: Laeufer; schreiber: Laeufer },
  { name, suche, schreiben, werte = [] }: Auftrag,
): Promise<Ergebnis> {
  const ergebnis: Ergebnis = { kennungen: [], fehler: [] };
  const scheitert = (wobei: string, fehler: unknown) => {
    console.error(`[${name}] ${wobei} fehlgeschlagen:`, fehlerText(fehler));
    ergebnis.fehler.push(fehler);
  };
  const schreibe = async (tenantId: string, ids: string[]) => {
    try {
      const { rows } = await schreiber.withClient((client, verwerfen) =>
        imMandantenArbeit(client, { tenantId, verwerfen }, () => client.query(schreiben, [tenantId, ids, ...werte])),
      );
      for (const { id } of rows) ergebnis.kennungen.push(id);
    } catch (fehler) {
      scheitert(`Kunde ${tenantId}`, fehler);
    }
  };
  try {
    for await (const zeilen of faelligeInPortionen(runner, suche, werte)) {
      for (const [tenantId, ids] of jeKunde(zeilen)) await schreibe(tenantId, ids);
    }
  } catch (fehler) {
    scheitert("Suche", fehler);
  }
  return ergebnis;
}

export function wirfGesammelt(name: string, fehler: unknown[]): void {
  if (fehler.length === 0) return;
  throw new AggregateError(fehler, `${name}: ${String(fehler.length)} Fehler, der erste: ${fehlerText(fehler[0])}`);
}
