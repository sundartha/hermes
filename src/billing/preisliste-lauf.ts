import type { Preiszeile } from "../begriffe/eingang.ts";
import { MS_PER_DAY, MS_PER_HOUR } from "../utils/eingang.ts";
import { lesePreisliste } from "./preisliste-csv.ts";

export const PREISLISTE_TAKT_MS = MS_PER_HOUR;

interface Fassung {
  link: string;
  preiszeilen: AsyncIterable<Preiszeile>;
  bisherGeprueftAtMs: number | null;
  geprueftAtMs: number;
}

interface Abhaengigkeiten {
  speicher: {
    stand: () => Promise<{ geprueftAm: string } | null>;
    uebernimm: (fassung: Fassung) => Promise<void>;
  };
  anbieter: {
    preislisteLink: () => Promise<string>;
    preislisteDatei: (link: string) => AsyncIterable<Uint8Array>;
  };
  schluesselVorhanden: boolean;
  jetzt: () => number;
}

export interface PreislisteLauf {
  pruefen: () => Promise<void>;
}

export function pruefungFaellig({ geprueftAtMs, jetztMs }: { geprueftAtMs: number | null; jetztMs: number }): boolean {
  return geprueftAtMs === null || jetztMs - geprueftAtMs >= MS_PER_DAY;
}

export function machePreislisteLauf({ speicher, anbieter, schluesselVorhanden, jetzt }: Abhaengigkeiten): PreislisteLauf {
  return {
    async pruefen() {
      if (!schluesselVorhanden) return;
      const stand = await speicher.stand();
      const bisherGeprueftAtMs = stand && Date.parse(stand.geprueftAm);
      const jetztMs = jetzt();
      if (!pruefungFaellig({ geprueftAtMs: bisherGeprueftAtMs, jetztMs })) return;
      const link = await anbieter.preislisteLink();
      const preiszeilen = lesePreisliste(anbieter.preislisteDatei(link));
      await speicher.uebernimm({ link, preiszeilen, bisherGeprueftAtMs, geprueftAtMs: jetztMs });
    },
  };
}
