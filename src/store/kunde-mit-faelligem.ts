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

export async function jeKundeMitFaelligem(
  { runner, schreiber }: { runner: Laeufer; schreiber: Laeufer },
  { name, suche, schreiben, werte = [] }: Auftrag,
): Promise<Ergebnis> {
  const portionSql = `SELECT id, tenant_id FROM (${suche}) faellig WHERE id > $1 ORDER BY id LIMIT $2`;
  const ergebnis: Ergebnis = { kennungen: [], fehler: [] };
  const scheitert = (wobei: string) => (fehler: unknown): Zeile[] => {
    console.error(`[${name}] ${wobei} fehlgeschlagen:`, fehlerText(fehler));
    ergebnis.fehler.push(fehler);
    return [];
  };
  let zeilen: Zeile[];
  let nach = "";
  do {
    zeilen = await liesUeberAlleKunden(runner, portionSql, [nach, PORTION, ...werte]).catch(scheitert("Suche"));
    for (const [tenantId, ids] of jeKunde(zeilen)) {
      const geschrieben = await schreiber
        .withClient((client, verwerfen) =>
          imMandantenArbeit(client, { tenantId, verwerfen }, async () => (await client.query(schreiben, [tenantId, ids, ...werte])).rows),
        )
        .catch(scheitert(`Kunde ${tenantId}`));
      for (const { id } of geschrieben) ergebnis.kennungen.push(id);
    }
    nach = zeilen.at(-1)?.id ?? nach;
  } while (zeilen.length === PORTION);
  return ergebnis;
}

export function wirfGesammelt(name: string, fehler: unknown[]): void {
  if (fehler.length === 0) return;
  throw new AggregateError(fehler, `${name}: ${String(fehler.length)} Fehler, der erste: ${fehlerText(fehler[0])}`);
}
