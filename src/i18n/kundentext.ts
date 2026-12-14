import { LOCALES, localeFor } from "./locales.ts";
import { spracheVon } from "./sprache.ts";

export type Textpaket = ReturnType<typeof localeFor>;

export interface Bedientext {
  bestand: { name: string; schluessel: readonly string[] };
  fremdeTexte: (
    bestand: { name: string; schluessel: readonly string[] },
    sprache: string,
  ) => Promise<Record<string, string> | null>;
}

export function kundentext<T>(sprache: string | null | undefined, waehle: (paket: Textpaket) => T): T;
export function kundentext(
  sprache: string | null | undefined,
  waehle: (paket: Textpaket) => string,
  bedientext: Bedientext,
): Promise<string>;
export function kundentext(
  sprache: string | null | undefined,
  waehle: (paket: Textpaket) => unknown,
  bedientext?: Bedientext,
): unknown {
  const fest = waehle(localeFor(sprache));
  if (!bedientext || !sprache || localeFor(sprache).language === spracheVon(sprache)) {
    return bedientext ? Promise.resolve(fest) : fest;
  }
  return uebersetzt(String(waehle(LOCALES.en)), spracheVon(sprache), bedientext);
}

async function uebersetzt(englisch: string, sprache: string, bedientext: Bedientext): Promise<string> {
  const texte = await bedientext.fremdeTexte(bedientext.bestand, sprache);
  return texte?.[englisch] ?? englisch;
}
