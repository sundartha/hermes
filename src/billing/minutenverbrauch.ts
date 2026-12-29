import { Router } from "express";
import type { BeschriebenePreiszeile } from "../begriffe/eingang.ts";
import { antworteFehler, fehlerText, HTTP_SERVICE_UNAVAILABLE } from "../utils/eingang.ts";
import { verbrauchsuebersicht, type Verbrauchsuebersicht } from "./verbrauchsuebersicht.ts";

const MINUTENVERBRAUCH_PATH = "/api/minutenverbrauch";
const NICHT_VERFUEGBAR = "nicht_verfuegbar";

interface Speicher {
  stand: () => Promise<{ link: string; geladenAm: string; ohneBeschreibungen: boolean } | null>;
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

  async function berechne(fassung: string): Promise<Verbrauchsuebersicht> {
    try {
      return await speicher.mitVorwahlpreisen(verbrauchsuebersicht);
    } catch (fehler) {
      if (gemerkt?.fassung === fassung) gemerkt = null;
      throw fehler;
    }
  }

  return {
    async lies() {
      const stand = await speicher.stand();
      if (!stand || stand.ohneBeschreibungen) return null;
      const fassung = `${stand.link} ${stand.geladenAm}`;
      if (gemerkt?.fassung !== fassung) gemerkt = { fassung, uebersicht: berechne(fassung) };
      const uebersicht = await gemerkt.uebersicht;
      return uebersicht.laender.length > 0 ? uebersicht : null;
    },
  };
}

export function makeMinutenverbrauchRoutes(minutenverbrauch: Minutenverbrauch): Router {
  const router = Router();

  router.get(MINUTENVERBRAUCH_PATH, (_req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    const nichtVerfuegbar = () => antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_VERFUEGBAR);
    minutenverbrauch
      .lies()
      .then((uebersicht) => (uebersicht ? res.json(uebersicht) : nichtVerfuegbar()))
      .catch((fehler: unknown) => {
        meldeMinutenverbrauchFehler(fehler);
        nichtVerfuegbar();
      });
  });

  return router;
}
