import type { BeschriebenePreiszeile } from "../begriffe/eingang.ts";
import { fehlerText, imHintergrund, MS_PER_DAY, MS_PER_HOUR } from "../utils/eingang.ts";
import { lesePreisliste } from "./preisliste-csv.ts";

export const PREISLISTE_TAKT_MS = MS_PER_HOUR;

const VORFALL_LADEN = "preisliste:laden";
const VORFALL_ANRUF = "preisliste:anruf";
const VORFALL_VERALTET = "preisliste:veraltet";
const VERALTET_NACH_TAGEN = 3;
const VERALTET_NACH_MS = VERALTET_NACH_TAGEN * MS_PER_DAY;
const MINDESTANTEIL = 0.5;

interface Vorfall {
  bucket: string;
  aktion: string;
  zeile: string;
  nowMs: number;
}

interface Fassung {
  link: string;
  preiszeilen: AsyncIterable<BeschriebenePreiszeile>;
  bisherGeprueftAtMs: number | null;
  geprueftAtMs: number;
}

interface Abhaengigkeiten {
  speicher: {
    stand: () => Promise<{ geprueftAm: string; zeilen: number; ohneBeschreibungen: boolean } | null>;
    hatPreise: () => Promise<boolean>;
    uebernimm: (fassung: Fassung) => Promise<void>;
  };
  anbieter: {
    preislisteLink: () => Promise<string>;
    preislisteDatei: (link: string) => AsyncIterable<Uint8Array>;
  };
  melde: (vorfall: Vorfall) => Promise<void>;
  meldeEinmal: (vorfall: Vorfall) => Promise<void>;
  entwarne: (vorfall: Vorfall) => Promise<void>;
  schluesselVorhanden: boolean;
  jetzt: () => number;
}

export interface PreislisteLauf {
  pruefen: () => Promise<void>;
  meldeAusfallBeimAnruf: (fehler: unknown) => void;
}

export function pruefungFaellig({ geprueftAtMs, jetztMs }: { geprueftAtMs: number | null; jetztMs: number }): boolean {
  return geprueftAtMs === null || jetztMs - geprueftAtMs >= MS_PER_DAY;
}

export function preislisteVeraltet({ geprueftAtMs, jetztMs }: { geprueftAtMs: number | null; jetztMs: number }): boolean {
  return geprueftAtMs !== null && jetztMs - geprueftAtMs > VERALTET_NACH_MS;
}

export function preislisteGeschrumpft({ zeilenBisher, zeilenNeu }: { zeilenBisher: number | null; zeilenNeu: number }): boolean {
  return zeilenBisher !== null && zeilenNeu < zeilenBisher * MINDESTANTEIL;
}

async function* nichtGeschrumpft(preiszeilen: AsyncIterable<BeschriebenePreiszeile>, zeilenBisher: number | null): AsyncGenerator<BeschriebenePreiszeile> {
  let zeilenNeu = 0;
  for await (const zeile of preiszeilen) {
    zeilenNeu += 1;
    yield zeile;
  }
  if (preislisteGeschrumpft({ zeilenBisher, zeilenNeu }))
    throw new Error(`Preisliste: weniger als die Hälfte der bisherigen Zeilen (bisher ${String(zeilenBisher)}, neu ${String(zeilenNeu)})`);
}

function meldungGescheitert(fehler: unknown): void {
  console.error("[preisliste] Meldung gescheitert:", fehlerText(fehler));
}

async function ohneAbbruch(melden: () => Promise<void>): Promise<void> {
  try {
    await melden();
  } catch (fehler) {
    meldungGescheitert(fehler);
  }
}

export function machePreislisteLauf({ speicher, anbieter, melde, meldeEinmal, entwarne, schluesselVorhanden, jetzt }: Abhaengigkeiten): PreislisteLauf {
  let laufend: Promise<void> | null = null;

  async function liesFaelligkeit() {
    const stand = await speicher.stand();
    const geprueftAtMs = stand && Date.parse(stand.geprueftAm);
    const jetztMs = jetzt();
    const faellig = stand?.ohneBeschreibungen === true || pruefungFaellig({ geprueftAtMs, jetztMs });
    return { stand, geprueftAtMs, jetztMs, faellig };
  }

  async function ladeWennFaellig(): Promise<void> {
    const { stand, geprueftAtMs: bisherGeprueftAtMs, jetztMs, faellig } = await liesFaelligkeit();
    if (!faellig) return;
    const link = await anbieter.preislisteLink();
    const preiszeilen = nichtGeschrumpft(lesePreisliste(anbieter.preislisteDatei(link)), stand?.zeilen ?? null);
    await speicher.uebernimm({ link, preiszeilen, bisherGeprueftAtMs, geprueftAtMs: jetztMs });
  }

  async function meldeFehler(bucket: string, was: string, fehler: unknown): Promise<void> {
    const zeile = `Hermes Betriebsmeldung\n${was}: ${fehlerText(fehler)}`;
    await melde({ bucket, aktion: "preisliste_fehler", zeile, nowMs: jetzt() });
  }

  async function meldeAlter(): Promise<void> {
    const { geprueftAtMs, jetztMs, faellig } = await liesFaelligkeit();
    const behoben = { aktion: "preisliste_behoben", zeile: "Hermes Betriebsmeldung\nPreisliste von Telnyx wieder erfolgreich geprüft", nowMs: jetztMs };
    if (!faellig) await entwarne({ bucket: VORFALL_LADEN, ...behoben });
    if (!preislisteVeraltet({ geprueftAtMs, jetztMs })) {
      await entwarne({ bucket: VORFALL_VERALTET, ...behoben });
      return;
    }
    const zeile = "Hermes Betriebsmeldung\nPreisliste von Telnyx seit mehr als drei Tagen nicht erfolgreich geprüft";
    await meldeEinmal({ bucket: VORFALL_VERALTET, aktion: "preisliste_veraltet", zeile, nowMs: jetztMs });
  }

  async function entwarneAnruf(): Promise<void> {
    if (!(await speicher.hatPreise())) return;
    const zeile = "Hermes Betriebsmeldung\nPreisliste von Telnyx wieder lesbar, Anrufe von Kunden sind wieder möglich";
    await entwarne({ bucket: VORFALL_ANRUF, aktion: "preisliste_behoben", zeile, nowMs: jetzt() });
  }

  async function meldeStand(): Promise<void> {
    await ohneAbbruch(meldeAlter);
    await ohneAbbruch(entwarneAnruf);
  }

  async function pruefeUndMelde(): Promise<void> {
    try {
      if (schluesselVorhanden) await ladeWennFaellig();
    } catch (fehler) {
      await ohneAbbruch(() => meldeFehler(VORFALL_LADEN, "Preisliste von Telnyx nicht übernommen", fehler));
      throw fehler;
    } finally {
      await meldeStand();
    }
  }

  return {
    async pruefen() {
      laufend ??= pruefeUndMelde().finally(() => {
        laufend = null;
      });
      await laufend;
    },
    meldeAusfallBeimAnruf(fehler) {
      imHintergrund(
        () => meldeFehler(VORFALL_ANRUF, "Preisliste von Telnyx fehlt oder ist nicht lesbar, deshalb starten keine Anrufe von Kunden", fehler),
        meldungGescheitert,
      );
    },
  };
}
