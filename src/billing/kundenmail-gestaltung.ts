import { KONTAKT_ADRESSE } from "../begriffe/kontakt.ts";

export type Sprache = "de" | "en";

export interface Mailtext {
  subject: string;
  text: string;
}

export type Baustein =
  | { art: "absatz"; text: string }
  | { art: "daten"; zeilen: readonly (readonly [string, string])[] }
  | { art: "knopf"; text: string; ziel: string }
  | { art: "ueberschrift"; text: string }
  | { art: "abschnitt"; heading: string; text: string };

export interface Mailbeschreibung {
  sprache: Sprache;
  betreff: string;
  titel: string;
  inhalt: readonly Baustein[];
}

const FIRMA = "Sundartha UG (haftungsbeschränkt)";

const FUSS = Object.freeze({
  de: {
    anschrift: "Poststraße 3, 40667 Meerbusch, Deutschland",
    links: ["Impressum: https://sundartha.com/impressum", "Datenschutz: https://sundartha.com/datenschutz"],
  },
  en: {
    anschrift: "Poststraße 3, 40667 Meerbusch, Germany",
    links: ["Legal notice: https://sundartha.com/legal/imprint", "Privacy: https://sundartha.com/legal/privacy"],
  },
});

function alsText(baustein: Baustein): string {
  switch (baustein.art) {
    case "absatz":
      return baustein.text;
    case "daten":
      return baustein.zeilen.map(([name, wert]) => `${name}: ${wert}`).join("\n");
    case "knopf":
      return `${baustein.text}:\n${baustein.ziel}`;
    case "ueberschrift":
      return `\n${baustein.text.toUpperCase()}`;
    case "abschnitt":
      return `${baustein.heading}\n${baustein.text}`;
  }
}

export function gestalteKundenmail({ sprache, betreff, titel, inhalt }: Mailbeschreibung): Mailtext {
  const { anschrift, links } = FUSS[sprache];
  const text = [
    titel,
    ...inhalt.map(alsText),
    ["--", FIRMA, anschrift, KONTAKT_ADRESSE, ...links].join("\n"),
  ].join("\n\n");
  return { subject: betreff, text };
}
