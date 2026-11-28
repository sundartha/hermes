import { KLAMMER_GRUPPE } from "../i18n/audio-tags.ts";

export const TTS_MODELLE = Object.freeze({
  eleven_v4_turbo: { tags: false },
  eleven_v3: { tags: true },
  eleven_v3_conversational: { tags: true },
} satisfies Record<string, { tags: boolean }>);

export const KLAMMER_IM_SPRECHTEXT = "klammer_im_sprechtext";

export class KlammerImSprechtext extends Error {
  constructor() {
    super(KLAMMER_IM_SPRECHTEXT);
    this.name = "KlammerImSprechtext";
  }
}

const hatTags = (modell: string | undefined): boolean =>
  modell !== undefined && Object.hasOwn(TTS_MODELLE, modell) && TTS_MODELLE[modell as keyof typeof TTS_MODELLE].tags;

export function sprechtext(text: string, modell: string | undefined): string {
  if (!hatTags(modell) && new RegExp(KLAMMER_GRUPPE.source).test(text)) throw new KlammerImSprechtext();
  return text;
}
