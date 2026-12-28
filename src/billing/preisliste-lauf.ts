import type { Preiszeile } from "../begriffe/eingang.ts";
import { lesePreisliste } from "./preisliste-csv.ts";

interface Abhaengigkeiten {
  speicher: {
    stand: () => Promise<object | null>;
    ladeInLeere: (fassung: { link: string; preiszeilen: AsyncIterable<Preiszeile> }) => Promise<void>;
  };
  anbieter: {
    preislisteLink: () => Promise<string>;
    preislisteDatei: (link: string) => AsyncIterable<Uint8Array>;
  };
  schluesselVorhanden: boolean;
}

export interface PreislisteLauf {
  laden: () => Promise<void>;
}

export function machePreislisteLauf({ speicher, anbieter, schluesselVorhanden }: Abhaengigkeiten): PreislisteLauf {
  return {
    async laden() {
      if (!schluesselVorhanden || (await speicher.stand())) return;
      const link = await anbieter.preislisteLink();
      await speicher.ladeInLeere({ link, preiszeilen: lesePreisliste(anbieter.preislisteDatei(link)) });
    },
  };
}
