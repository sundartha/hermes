import { readFileSync } from "node:fs";
import { z } from "zod";

const ABSCHNITT = z.object({ heading: z.string(), text: z.string() });
const RECHTSTEXT = z.object({ title: z.string(), note: z.string().optional(), sections: z.array(ABSCHNITT) });

type Abschnitt = z.infer<typeof ABSCHNITT>;

type Sprache = "de" | "en";

const DREI_TEILE = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string(), z.string()]);

export interface Rechtstexte {
  belehrung: readonly Abschnitt[];
  agb: { title: string; abschnitte: readonly Abschnitt[]; note?: string | undefined };
}

const ORDNER = new URL("../../apps/web/src/data/legal/", import.meta.url);

const BELEHRUNG: Readonly<Record<Sprache, { abschnitt: string; teile: RegExp }>> = Object.freeze({
  de: {
    abschnitt: "Widerrufsrecht für Verbraucher",
    teile:
      /^Widerrufsbelehrung — (Widerrufsrecht): (.+) (Folgen des Widerrufs): (.+) (Muster-Widerrufsformular) (\(.+)$/,
  },
  en: {
    abschnitt: "Right of withdrawal for consumers",
    teile:
      /^Instructions on withdrawal — (Right of withdrawal): (.+) (Effects of withdrawal): (.+) (Model withdrawal form) (\(.+)$/,
  },
});

function laden(sprache: Sprache): Rechtstexte {
  const { title, note, sections } = RECHTSTEXT.parse(
    JSON.parse(readFileSync(new URL(`terms.${sprache}.json`, ORDNER), "utf8")),
  );
  const { abschnitt, teile } = BELEHRUNG[sprache];
  const gefunden = teile.exec(sections.find((eintrag) => eintrag.heading === abschnitt)?.text ?? "");
  const gelesen = DREI_TEILE.safeParse(gefunden?.slice(1));
  if (!gelesen.success) throw new Error(`AGB (${sprache}): Widerrufsbelehrung nicht in drei Teilen lesbar`);
  const [recht, rechtText, folgen, folgenText, muster, musterText] = gelesen.data;
  return {
    belehrung: [
      { heading: recht, text: rechtText },
      { heading: folgen, text: folgenText },
      { heading: muster, text: musterText },
    ],
    agb: { title, abschnitte: sections.filter((eintrag) => eintrag.heading !== abschnitt), note },
  };
}

export const RECHTSTEXTE: Readonly<Record<Sprache, Rechtstexte>> = Object.freeze({
  de: Object.freeze(laden("de")),
  en: Object.freeze(laden("en")),
});
