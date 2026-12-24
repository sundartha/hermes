import { readFileSync } from "node:fs";
import { z } from "zod";

const ABSCHNITT = z.object({ heading: z.string(), text: z.string() });
const RECHTSTEXT = z.object({ title: z.string(), note: z.string().optional(), sections: z.array(ABSCHNITT) });

type Abschnitt = z.infer<typeof ABSCHNITT>;

type Sprache = "de" | "en";

const ORDNER = new URL("../../apps/web/src/data/legal/", import.meta.url);
const ANBIETER_UEBERSCHRIFTEN: Readonly<Record<Sprache, readonly string[]>> = Object.freeze({
  de: ["Anbieter", "Kontakt"],
  en: ["Provider", "Contact"],
});

function laden(datei: string): z.infer<typeof RECHTSTEXT> {
  return RECHTSTEXT.parse(JSON.parse(readFileSync(new URL(datei, ORDNER), "utf8")));
}

function ausgeben({ heading, text }: Abschnitt): string {
  return `${heading}\n${text}`;
}

function anbieterText(sprache: Sprache): string {
  const { sections } = laden(`imprint.${sprache}.json`);
  return ANBIETER_UEBERSCHRIFTEN[sprache]
    .map((ueberschrift) => {
      const abschnitt = sections.find((eintrag) => eintrag.heading === ueberschrift);
      if (!abschnitt) throw new Error(`Impressum (${sprache}): Abschnitt ${ueberschrift} fehlt`);
      return ausgeben(abschnitt);
    })
    .join("\n\n");
}

function agbText(sprache: Sprache): string {
  const { title, note, sections } = laden(`terms.${sprache}.json`);
  return [title, ...sections.map(ausgeben), ...(note ? [note] : [])].join("\n\n");
}

export const RECHTSTEXTE: Readonly<Record<Sprache, { anbieter: string; agb: string }>> = Object.freeze({
  de: Object.freeze({ anbieter: anbieterText("de"), agb: agbText("de") }),
  en: Object.freeze({ anbieter: anbieterText("en"), agb: agbText("en") }),
});
