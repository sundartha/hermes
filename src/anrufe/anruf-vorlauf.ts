import { LOG_TAG, beginneTeilzeiten, type Teilzeiten } from "../elevenlabs/anrufstart-messung.ts";

const TEILE = ["ms_briefing", "ms_sperre", "ms_platz", "ms_speichern", "ms_tts"];

export interface Vorlauf extends Pick<Teilzeiten, "starte" | "teil"> {
  briefing: <B>(lauf: () => Promise<B>) => Promise<B>;
  bisWahl: <T>(callId: string, lauf: () => Promise<T>) => Promise<T>;
}

export function beginneVorlauf(jetztMs: () => number): Vorlauf {
  const von = jetztMs();
  const teilzeiten = beginneTeilzeiten(jetztMs);
  return {
    starte: teilzeiten.starte,
    teil: teilzeiten.teil,
    briefing: (lauf) => teilzeiten.teil("ms_briefing", lauf),
    async bisWahl<T>(callId: string, lauf: () => Promise<T>): Promise<T> {
      try {
        return await lauf();
      } finally {
        const ms = String(jetztMs() - von);
        console.log(`${LOG_TAG} place_call_bis_wahl ms=${ms} ${teilzeiten.felder(TEILE)} call=${callId}`);
      }
    },
  };
}
