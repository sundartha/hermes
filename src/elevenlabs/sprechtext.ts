import { KLAMMER_GRUPPE } from "../i18n/audio-tags.ts";

export const TTS_MODELLE: Readonly<Record<string, { tags: boolean }>> = Object.freeze({
  eleven_v4_turbo: { tags: false },
  eleven_v3: { tags: true },
  eleven_v3_conversational: { tags: true },
});

export const KLAMMER_IM_SPRECHTEXT = "klammer_im_sprechtext";

export class KlammerImSprechtext extends Error {
  constructor() {
    super(KLAMMER_IM_SPRECHTEXT);
  }
}

const hatTags = (modell: string): boolean => TTS_MODELLE[modell]?.tags === true;

export const klammerOhneTags = (text: string, modell: string | undefined): boolean =>
  !hatTags(String(modell)) && text.search(KLAMMER_GRUPPE) >= 0;

export function sprechtext(text: string, modell: string | undefined): string {
  if (klammerOhneTags(text, modell)) throw new KlammerImSprechtext();
  return text;
}
