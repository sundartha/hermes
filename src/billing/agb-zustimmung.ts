import { sha256Hex } from "../utils/eingang.ts";

const KENNUNG_ZEICHEN = 16;

const kennungVon = (text: string): string => sha256Hex(text).slice(0, KENNUNG_ZEICHEN);

interface AgbText {
  title: string;
  sections: readonly { heading: string; text: string }[];
}

export function agbKennung({ title, sections }: AgbText): string {
  return kennungVon(JSON.stringify([title, sections.map(({ heading, text }) => [heading, text])]));
}

export interface AboZustimmung {
  gezeigt: { text: string; fassung: string };
  wortlaut: string;
}

export function zustimmungMitAgb({ satz, kennung, widerruf }: { satz: string; kennung: string; widerruf: string }): AboZustimmung {
  const wortlaut = `${satz} (AGB-Fassung ${kennung}) ${widerruf}`;
  return { gezeigt: { text: widerruf, fassung: kennungVon(wortlaut) }, wortlaut };
}
