import type { Preiszeile } from "../begriffe/eingang.ts";
import { fehlerText, MS_PER_DAY, MS_PER_HOUR } from "../utils/eingang.ts";
import { lesePreisliste } from "./preisliste-csv.ts";

export const PREISLISTE_TAKT_MS = MS_PER_HOUR;

const VORFALL_LADEN = "preisliste:laden";
const MINDESTANTEIL = 0.5;

interface Vorfall {
  bucket: string;
  aktion: string;
  zeile: string;
  nowMs: number;
}

interface Fassung {
  link: string;
  preiszeilen: AsyncIterable<Preiszeile>;
  bisherGeprueftAtMs: number | null;
  geprueftAtMs: number;
}

interface Abhaengigkeiten {
  speicher: {
    stand: () => Promise<{ geprueftAm: string; zeilen: number } | null>;
    uebernimm: (fassung: Fassung) => Promise<void>;
  };
  anbieter: {
    preislisteLink: () => Promise<string>;
    preislisteDatei: (link: string) => AsyncIterable<Uint8Array>;
  };
  melde: (vorfall: Vorfall) => Promise<void>;
  entwarne: (vorfall: Vorfall) => Promise<void>;
  schluesselVorhanden: boolean;
  jetzt: () => number;
}

export interface PreislisteLauf {
  pruefen: () => Promise<void>;
}

export function pruefungFaellig({ geprueftAtMs, jetztMs }: { geprueftAtMs: number | null; jetztMs: number }): boolean {
  return geprueftAtMs === null || jetztMs - geprueftAtMs >= MS_PER_DAY;
}

export function preislisteGeschrumpft({ zeilenBisher, zeilenNeu }: { zeilenBisher: number | null; zeilenNeu: number }): boolean {
  return zeilenBisher !== null && zeilenNeu < zeilenBisher * MINDESTANTEIL;
}

async function* nichtGeschrumpft(preiszeilen: AsyncIterable<Preiszeile>, zeilenBisher: number | null): AsyncGenerator<Preiszeile> {
  let zeilenNeu = 0;
  for await (const zeile of preiszeilen) {
    zeilenNeu += 1;
    yield zeile;
  }
  if (preislisteGeschrumpft({ zeilenBisher, zeilenNeu }))
    throw new Error(`Preisliste: weniger als die Hälfte der bisherigen Zeilen (bisher ${String(zeilenBisher)}, neu ${String(zeilenNeu)})`);
}

export function machePreislisteLauf({ speicher, anbieter, melde, entwarne, schluesselVorhanden, jetzt }: Abhaengigkeiten): PreislisteLauf {
  let laufend: Promise<void> | null = null;

  async function liesFaelligkeit() {
    const stand = await speicher.stand();
    const geprueftAtMs = stand && Date.parse(stand.geprueftAm);
    const jetztMs = jetzt();
    return { stand, geprueftAtMs, jetztMs, faellig: pruefungFaellig({ geprueftAtMs, jetztMs }) };
  }

  async function ladeWennFaellig(): Promise<void> {
    const { stand, geprueftAtMs: bisherGeprueftAtMs, jetztMs, faellig } = await liesFaelligkeit();
    if (!faellig) return;
    const link = await anbieter.preislisteLink();
    const preiszeilen = nichtGeschrumpft(lesePreisliste(anbieter.preislisteDatei(link)), stand?.zeilen ?? null);
    await speicher.uebernimm({ link, preiszeilen, bisherGeprueftAtMs, geprueftAtMs: jetztMs });
  }

  async function meldeFehler(fehler: unknown): Promise<void> {
    const zeile = `Hermes Betriebsmeldung\nPreisliste von Telnyx nicht übernommen: ${fehlerText(fehler)}`;
    await melde({ bucket: VORFALL_LADEN, aktion: "preisliste_fehler", zeile, nowMs: jetzt() });
  }

  async function entwarneWennGeprueft(): Promise<void> {
    const { faellig, jetztMs } = await liesFaelligkeit();
    if (faellig) return;
    const zeile = "Hermes Betriebsmeldung\nPreisliste von Telnyx wieder erfolgreich geprüft";
    await entwarne({ bucket: VORFALL_LADEN, aktion: "preisliste_behoben", zeile, nowMs: jetztMs });
  }

  async function pruefeUndMelde(): Promise<void> {
    try {
      await ladeWennFaellig();
    } catch (fehler) {
      await meldeFehler(fehler);
      throw fehler;
    }
    await entwarneWennGeprueft();
  }

  return {
    async pruefen() {
      if (!schluesselVorhanden) return;
      laufend ??= pruefeUndMelde().finally(() => {
        laufend = null;
      });
      await laufend;
    },
  };
}
