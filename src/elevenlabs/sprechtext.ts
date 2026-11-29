import { modellHatTags } from "../begriffe/tts-modelle.ts";

export const KLAMMER_IM_SPRECHTEXT = "klammer_im_sprechtext";

export class KlammerImSprechtext extends Error {
  constructor() {
    super(KLAMMER_IM_SPRECHTEXT);
  }
}

export const klammerOhneTags = (text: string, modell: string | undefined): boolean =>
  !modellHatTags(String(modell)) && (text.includes("[") || text.includes("]"));

export function sprechtext(text: string, modell: string | undefined): string {
  if (klammerOhneTags(text, modell)) throw new KlammerImSprechtext();
  return text;
}
