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

export type Versuch = (anweisung: () => Promise<unknown>) => Promise<boolean>;

export interface Auswahl {
  tenantId: string;
  versuch?: Versuch;
}

export const ohneRuecksprung: Versuch = async (anweisung) => {
  await anweisung();
  return true;
};

export type AlsGelesen<Zeile> = <T extends Zeile>(zeile: T, gelesen?: Zeile) => T;

export function macheAlsGelesen<Zeile extends object>(
  bekannt: WeakMap<object, Werte>,
  werteVon: (zeile: Zeile) => Werte,
): AlsGelesen<Zeile> {
  function uebernehmen(zeile: Zeile, gelesen: Zeile): void {
    const vorher = bekannt.get(zeile);
    const eigen = werteVon(zeile);
    const stand = werteVon(gelesen);
    const offen = Object.keys(stand).filter((feld) => vorher?.[feld] !== eigen[feld]);
    Object.assign(zeile, gelesen, stand, Object.fromEntries(offen.map((feld) => [feld, eigen[feld]])));
    bekannt.set(zeile, stand);
  }

  return <T extends Zeile>(zeile: T, gelesen?: Zeile): T => {
    if (gelesen) uebernehmen(zeile, gelesen);
    else bekannt.set(zeile, werteVon(zeile));
    return zeile;
  };
}

export interface Stand<Zeile> {
  istNeu: (zeile: Zeile) => boolean;
  istOffen: (zeile: Zeile) => boolean;
}

interface Vergleich<Zeile, Feld> extends Stand<Zeile> {
  geaenderte: (zeile: Zeile, werte: Werte) => Feld[];
}

export function macheStand<Zeile extends object, Feld extends string>(
  bekannt: WeakMap<object, Werte>,
  werteVon: (zeile: Zeile) => Werte,
  felder: Feld[],
): Vergleich<Zeile, Feld> {
  const geaenderte = (zeile: Zeile, werte: Werte): Feld[] => {
    const vorher = bekannt.get(zeile);
    return vorher ? felder.filter((feld) => vorher[feld] !== werte[feld]) : felder;
  };
  return {
    geaenderte,
    istNeu: (zeile) => !bekannt.has(zeile),
    istOffen: (zeile) => bekannt.has(zeile) && geaenderte(zeile, werteVon(zeile)).length > 0,
  };
}

const parameter = (index: number): string => `$${String(index + ERSTER_WERT)}`;

export interface NummernSchreiber extends Stand<Nummer> {
  alsGelesen: AlsGelesen<Nummer>;
  schreiben: (client: Client, nummern: readonly Nummer[], auswahl: Auswahl) => Promise<Geschrieben[]>;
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

  const { geaenderte, istNeu, istOffen } = macheStand(bekannt, werteVon, felder);

  return {
    alsGelesen: macheAlsGelesen(bekannt, werteVon),
    istNeu,
    istOffen,
    async schreiben(client, nummern, { tenantId, versuch = ohneRuecksprung }): Promise<Geschrieben[]> {
      const geschrieben: Geschrieben[] = [];
      for (const nummer of nummern.filter((zeile) => zeile.tenantId === tenantId)) {
        const werte = werteVon(nummer);
        const geaendert = geaenderte(nummer, werte);
        if (geaendert.length === 0) continue;
        const gelungen = await versuch(() =>
          bekannt.has(nummer)
            ? aendern(client, { nummer, geaendert, werte })
            : client.query(anlegenSql, [nummer.id, nummer.tenantId, ...felder.map((feld) => werte[feld])]),
        );
        if (gelungen) geschrieben.push([nummer, werte]);
      }
      return geschrieben;
    },
    bestaetigen(geschrieben: readonly Geschrieben[]): void {
      for (const [nummer, werte] of geschrieben) bekannt.set(nummer, werte);
    },
  };
}
