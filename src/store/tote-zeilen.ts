const ALLE_TABELLEN = "alle Tabellen";
// Postgres räumt erst ab 50 toten Zeilen plus 20 % der Tabelle auf. In kleineren Tabellen ist ein hoher Anteil deshalb normal.
const MINDESTZEILEN = 1000;

export interface Tabellenzeilen {
  tabelle: string;
  lebend: number;
  tot: number;
}

export interface ToteZeilen {
  tabelle: string;
  anteil: number;
  tot: number;
  zeilen: number;
}

function anteilVon({ tabelle, lebend, tot }: Tabellenzeilen): ToteZeilen {
  const zeilen = lebend + tot;
  return { tabelle, anteil: zeilen === 0 ? 0 : tot / zeilen, tot, zeilen };
}

export function toteZeilen(tabellen: Tabellenzeilen[]): ToteZeilen[] {
  const grosse = tabellen.filter(({ lebend, tot }) => lebend + tot >= MINDESTZEILEN);
  const summe = (feld: "lebend" | "tot"): number => grosse.reduce((bisher, tabelle) => bisher + tabelle[feld], 0);
  const betroffene = grosse
    .filter(({ tot }) => tot > 0)
    .map(anteilVon)
    .toSorted((eine, andere) => andere.anteil - eine.anteil);
  return [anteilVon({ tabelle: ALLE_TABELLEN, lebend: summe("lebend"), tot: summe("tot") }), ...betroffene.slice(0, 1)];
}
