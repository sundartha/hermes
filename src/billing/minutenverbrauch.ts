import type { BeschriebenePreiszeile } from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { verbrauchsuebersicht, type Verbrauchsuebersicht } from "./verbrauchsuebersicht.ts";

interface Speicher {
  stand: () => Promise<{ link: string; geladenAm: string } | null>;
  mitVorwahlpreisen: <T>(arbeit: (zeilen: AsyncIterable<BeschriebenePreiszeile>) => Promise<T>) => Promise<T>;
}

export interface Minutenverbrauch {
  lies: () => Promise<Verbrauchsuebersicht | null>;
}

export function meldeMinutenverbrauchFehler(fehler: unknown): void {
  console.error("[minutenverbrauch] Übersicht nicht verfügbar:", fehlerText(fehler));
}

export function macheMinutenverbrauch(speicher: Speicher): Minutenverbrauch {
  let gemerkt: { fassung: string; uebersicht: Promise<Verbrauchsuebersicht> } | null = null;

  async function berechne(): Promise<Verbrauchsuebersicht> {
    try {
      return await speicher.mitVorwahlpreisen(verbrauchsuebersicht);
    } catch (fehler) {
      gemerkt = null;
      throw fehler;
    }
  }

  return {
    async lies() {
      const stand = await speicher.stand();
      if (!stand) return null;
      const fassung = `${stand.link} ${stand.geladenAm}`;
      if (gemerkt?.fassung !== fassung) gemerkt = { fassung, uebersicht: berechne() };
      const uebersicht = await gemerkt.uebersicht;
      return uebersicht.laender.length > 0 ? uebersicht : null;
    },
  };
}
