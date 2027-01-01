import { z } from "zod";

import { imMandantenArbeit, inEigenerTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden, type Leser } from "../db/ueber-alle-kunden.ts";
import { fehlerText } from "../utils/eingang.ts";

const PORTION = 500;
const GEFUNDENE = z.array(z.object({ tenant_id: z.string() }).passthrough());
const FAELLIGE = z.array(z.object({ id: z.string(), tenant_id: z.string() }));

interface Kundenzeile {
  tenant_id: string;
}

type Gefunden = z.infer<typeof GEFUNDENE>[number];
type Zeile = z.infer<typeof FAELLIGE>[number];

interface Laeufer<Gelesen = unknown> {
  withClient: <T>(arbeit: (client: Leser<Gelesen>) => Promise<T>) => Promise<T>;
}

interface Auftrag {
  name: string;
  suche: string;
  schreiben: string;
  werte?: unknown[];
}

interface Anspruch<Beansprucht> {
  grund: string;
  suche: string;
  werte: unknown[];
  beanspruchen: (client: Leser<Beansprucht>, kunde: { tenantId: string; zeilen: Gefunden[] }) => Promise<{ rows: Beansprucht[] }>;
}

interface Ergebnis<Geschrieben> {
  zeilen: Geschrieben[];
  fehler: unknown[];
}

function jeKunde<Gefunden extends Kundenzeile>(zeilen: Gefunden[]): Map<string, Gefunden[]> {
  const kunden = new Map<string, Gefunden[]>();
  for (const zeile of zeilen) {
    const eigene = kunden.get(zeile.tenant_id);
    if (eigene) eigene.push(zeile);
    else kunden.set(zeile.tenant_id, [zeile]);
  }
  return kunden;
}

export async function beanspruecheJeKunde<Beansprucht>(
  { runner, schreiber }: { runner: Laeufer; schreiber: Laeufer<Beansprucht> },
  { grund, suche, werte, beanspruchen }: Anspruch<Beansprucht>,
): Promise<Beansprucht[]> {
  const gefunden = GEFUNDENE.parse(await liesUeberAlleKunden(runner, suche, { werte }));
  if (gefunden.length === 0) return [];
  return schreiber.withClient((client) =>
    inEigenerTransaktion(client, { grund }, async () => {
      const beansprucht: Beansprucht[] = [];
      for (const [tenantId, zeilen] of jeKunde(gefunden)) {
        await kundeFestlegen(client, tenantId);
        const { rows } = await beanspruchen(client, { tenantId, zeilen });
        beansprucht.push(...rows);
      }
      return beansprucht;
    }),
  );
}

export async function* faelligeInPortionen(runner: Laeufer, suche: string, werte: unknown[]): AsyncGenerator<Zeile[]> {
  const portionSql = `SELECT id, tenant_id FROM (${suche}) faellig WHERE id > $1 ORDER BY id LIMIT $2`;
  let zeilen: Zeile[];
  let nach = "";
  do {
    zeilen = FAELLIGE.parse(await liesUeberAlleKunden(runner, portionSql, { werte: [nach, PORTION, ...werte] }));
    yield zeilen;
    nach = zeilen.at(-1)?.id ?? nach;
  } while (zeilen.length === PORTION);
}

export async function jeKundeMitFaelligem<Geschrieben>(
  { runner, schreiber }: { runner: Laeufer; schreiber: Laeufer<Geschrieben> },
  { name, suche, schreiben, werte = [] }: Auftrag,
): Promise<Ergebnis<Geschrieben>> {
  const ergebnis: Ergebnis<Geschrieben> = { zeilen: [], fehler: [] };
  const scheitert = (wobei: string, fehler: unknown) => {
    console.error(`[${name}] ${wobei} fehlgeschlagen:`, fehlerText(fehler));
    ergebnis.fehler.push(fehler);
  };
  const schreibe = async (tenantId: string, ids: string[]) => {
    try {
      const { rows } = await schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => client.query(schreiben, [tenantId, ids, ...werte])),
      );
      ergebnis.zeilen.push(...rows);
    } catch (fehler) {
      scheitert(`Kunde ${tenantId}`, fehler);
    }
  };
  try {
    for await (const zeilen of faelligeInPortionen(runner, suche, werte)) {
      for (const [tenantId, eigene] of jeKunde(zeilen)) await schreibe(tenantId, eigene.map(({ id }) => id));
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
