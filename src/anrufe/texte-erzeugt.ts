import type { Texte } from "./uebersetzungs-modell.ts";

export interface TextOrt {
  bestand: string;
  sprache: string;
  schluesselHash: string;
}

export interface TextAblage {
  lesen: (ort: TextOrt) => Promise<Texte | null>;
  ablegen: (ort: TextOrt, werte: Texte) => Promise<Texte>;
}

export const schluesselVon = ({ bestand, sprache, schluesselHash }: TextOrt): string[] => [bestand, sprache, schluesselHash];

export function makeSpeicherTexteErzeugt(): TextAblage {
  const ablage = new Map<string, Texte>();
  return {
    lesen: (ort) => Promise.resolve(ablage.get(JSON.stringify(schluesselVon(ort))) ?? null),
    ablegen: (ort, werte) => {
      const key = JSON.stringify(schluesselVon(ort));
      if (!ablage.has(key)) ablage.set(key, werte);
      return Promise.resolve(ablage.get(key) ?? werte);
    },
  };
}
