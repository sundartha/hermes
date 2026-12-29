import { eigeneNummernJeLand, isDenied, preisAusVorwahlen, type BeschriebenePreiszeile } from "../begriffe/eingang.ts";
import { minutenfaktorSaetze } from "./konfiguration-bei-bedarf.ts";
import { minutenfaktor } from "./restminuten.ts";

type Anschlussart = "festnetz" | "handy";
type Spanne = [kleinster: number, groesster: number];
type Verbrauch = Record<Anschlussart, Spanne>;
type Zeilen = AsyncIterable<BeschriebenePreiszeile> | Iterable<BeschriebenePreiszeile>;

export interface Verbrauchsuebersicht {
  nummernlaender: string[];
  laender: { land: string; verbrauch: Record<string, Verbrauch> }[];
}

type Spannen = Map<string, Map<string, Partial<Verbrauch>>>;

const KEIN_LAND = "ZZ";
const SONDERNUMMER =
  /premium|special|freephone|toll free|numbering|short code|shared cost|paging|satellite|globalstar|\b(?:services?|ngn|ngcs|vas)\b/i;
const HANDY = /mobile/i;

function anschlussartVon({ beschreibung }: BeschriebenePreiszeile): Anschlussart | null {
  if (!beschreibung || SONDERNUMMER.test(beschreibung)) return null;
  return HANDY.test(beschreibung) ? "handy" : "festnetz";
}

function erweitert(spanne: Spanne | undefined, faktor: number): Spanne {
  return spanne ? [Math.min(spanne[0], faktor), Math.max(spanne[1], faktor)] : [faktor, faktor];
}

async function* jeVorwahl(zeilen: Zeilen): AsyncGenerator<{ eigene: BeschriebenePreiszeile[]; mitKuerzeren: BeschriebenePreiszeile[] }> {
  let kuerzere: BeschriebenePreiszeile[] = [];
  let eigene: BeschriebenePreiszeile[] = [];
  for await (const zeile of zeilen) {
    if (eigene[0] && eigene[0].zielvorwahl !== zeile.zielvorwahl) {
      const mitKuerzeren = [...kuerzere, ...eigene];
      yield { eigene, mitKuerzeren };
      kuerzere = mitKuerzeren.filter(({ zielvorwahl }) => zeile.zielvorwahl.startsWith(zielvorwahl));
      eigene = [];
    }
    eigene.push(zeile);
  }
  if (eigene.length > 0) yield { eigene, mitKuerzeren: [...kuerzere, ...eigene] };
}

function merkeFaktor(spannen: Spannen, { land, art, von, faktor }: { land: string; art: Anschlussart; von: string; faktor: number }): void {
  const jeNummernland = spannen.get(land) ?? new Map<string, Partial<Verbrauch>>();
  const verbrauch = jeNummernland.get(von) ?? {};
  verbrauch[art] = erweitert(verbrauch[art], faktor);
  spannen.set(land, jeNummernland.set(von, verbrauch));
}

function mitBeidenArten({ festnetz, handy }: Partial<Verbrauch>): Verbrauch | null {
  const vorhandene = festnetz ?? handy;
  return vorhandene ? { festnetz: vorhandene, handy: handy ?? vorhandene } : null;
}

export async function verbrauchsuebersicht(zeilen: Zeilen): Promise<Verbrauchsuebersicht> {
  const eigeneNummern = eigeneNummernJeLand();
  const saetze = minutenfaktorSaetze();
  const spannen: Spannen = new Map();
  for await (const { eigene, mitKuerzeren } of jeVorwahl(zeilen)) {
    const anschluesse = eigene.flatMap((zeile) => {
      const art = anschlussartVon(zeile);
      return art && zeile.land !== KEIN_LAND && !isDenied(`+${zeile.zielvorwahl}`) ? [{ land: zeile.land, art }] : [];
    });
    if (anschluesse.length === 0) continue;
    for (const nummer of eigeneNummern) {
      const preis = preisAusVorwahlen(nummer, mitKuerzeren);
      if (preis === null) continue;
      const faktor = minutenfaktor(preis, saetze);
      for (const anschluss of anschluesse) merkeFaktor(spannen, { ...anschluss, von: nummer.land, faktor });
    }
  }
  return {
    nummernlaender: eigeneNummern.map(({ land }) => land),
    laender: Array.from(spannen, ([land, jeNummernland]) => ({
      land,
      verbrauch: Object.fromEntries(
        Array.from(jeNummernland).flatMap(([von, arten]) => {
          const verbrauch = mitBeidenArten(arten);
          return verbrauch ? [[von, verbrauch]] : [];
        }),
      ),
    })),
  };
}
