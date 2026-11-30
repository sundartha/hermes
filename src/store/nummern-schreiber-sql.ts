import { DEFAULT_PROVIDER } from "../begriffe/nummern-vergabe.ts";

const ERSTER_WERT = 3;
const PROVIDER = "provider";

export type Spalten = Readonly<Record<string, string>>;
type Werte = Record<string, unknown>;

export interface Nummer {
  id: string;
  tenantId: string;
  [feld: string]: unknown;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

export type Geschrieben = [Nummer, Werte];

const parameter = (index: number): string => `$${String(index + ERSTER_WERT)}`;

export function macheAlsGelesen<Z extends object, W extends Record<string, unknown>>(
  bekannt: WeakMap<object, W>,
  werteVon: (zeile: Z) => W,
) {
  return <T extends Z>(zeile: T, gelesen: Z = zeile): T => {
    const vorher = bekannt.get(zeile);
    const eigene = Object.entries(werteVon(zeile)).filter(([feld, wert]) => vorher && vorher[feld] !== wert);
    const behalten = Object.fromEntries(eigene.map(([feld]) => [feld, Reflect.get(zeile, feld)]));
    bekannt.set(zeile, werteVon(gelesen));
    return Object.assign(zeile, gelesen, behalten);
  };
}

export interface NummernSchreiber {
  alsGelesen: <T extends Nummer>(nummer: T, gelesen?: Nummer) => T;
  schreiben: (client: Client, nummern: readonly Nummer[], tenantId: string) => Promise<Geschrieben[]>;
  bestaetigen: (geschrieben: readonly Geschrieben[]) => void;
}

export function macheNummernSchreiber(spalten: Spalten): NummernSchreiber {
  const paare = Object.entries(spalten);
  const felder = Object.keys(spalten);
  const bekannt = new WeakMap<object, Werte>();
  const anlegenSql = `INSERT INTO number (id, tenant_id, ${paare.map(([, spalte]) => spalte).join(", ")})
  VALUES ($1, $2, ${felder.map((feld, index) => parameter(index)).join(", ")})
  ON CONFLICT (id) DO UPDATE SET ${paare.map(([, spalte]) => `${spalte} = EXCLUDED.${spalte}`).join(", ")}
  WHERE number.tenant_id = EXCLUDED.tenant_id`;

  function werteVon(nummer: Nummer): Werte {
    const werte: Werte = {};
    for (const feld of felder) werte[feld] = nummer[feld] ?? null;
    werte[PROVIDER] = nummer[PROVIDER] ?? DEFAULT_PROVIDER;
    return werte;
  }

  function aendern(client: Client, { nummer, geaendert, werte }: { nummer: Nummer; geaendert: string[]; werte: Werte }) {
    const betroffen = paare.filter(([feld]) => geaendert.includes(feld));
    const setzen = betroffen.map(([, spalte], index) => `${spalte} = ${parameter(index)}`).join(", ");
    return client.query(`UPDATE number SET ${setzen} WHERE tenant_id = $1 AND id = $2`, [
      nummer.tenantId,
      nummer.id,
      ...betroffen.map(([feld]) => werte[feld]),
    ]);
  }

  return {
    alsGelesen: macheAlsGelesen(bekannt, werteVon),
    async schreiben(client: Client, nummern: readonly Nummer[], tenantId: string): Promise<Geschrieben[]> {
      const geschrieben: Geschrieben[] = [];
      for (const nummer of nummern.filter((zeile) => zeile.tenantId === tenantId)) {
        const werte = werteVon(nummer);
        const vorher = bekannt.get(nummer);
        const geaendert = vorher ? felder.filter((feld) => vorher[feld] !== werte[feld]) : felder;
        if (geaendert.length === 0) continue;
        if (vorher) await aendern(client, { nummer, geaendert, werte });
        else await client.query(anlegenSql, [nummer.id, nummer.tenantId, ...felder.map((feld) => werte[feld])]);
        geschrieben.push([nummer, werte]);
      }
      return geschrieben;
    },
    bestaetigen(geschrieben: readonly Geschrieben[]): void {
      for (const [nummer, werte] of geschrieben) bekannt.set(nummer, werte);
    },
  };
}
