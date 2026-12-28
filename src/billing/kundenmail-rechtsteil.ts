import { RECHTSTEXTE } from "./rechtstexte.ts";
import { widerrufZustimmungText } from "../i18n/eingang.ts";
import { absatz, type Baustein, type Sprache } from "./kundenmail-gestaltung.ts";

const WORTE = {
  de: {
    zustimmungTitel: "Beginn vor Ende der Widerrufsfrist",
    zustimmung: "Beim Kauf hast du erklärt:",
    zitat: (text: string) => `„${text}“`,
    belehrung: "Widerrufsbelehrung",
  },
  en: {
    zustimmungTitel: "Start before the withdrawal period ends",
    zustimmung: "When purchasing you declared:",
    zitat: (text: string) => `“${text}”`,
    belehrung: "Instructions on withdrawal",
  },
} as const;

const ueberschrift = (text: string): Baustein => ({ art: "ueberschrift", text });
const abschnitt = (inhalt: { heading: string; text: string }): Baustein => ({ art: "abschnitt", ...inhalt });

export function rechtsteil(sprache: Sprache): readonly Baustein[] {
  const worte = WORTE[sprache];
  const { belehrung, agb } = RECHTSTEXTE[sprache];
  return [
    ueberschrift(worte.zustimmungTitel),
    absatz(worte.zustimmung),
    absatz(worte.zitat(widerrufZustimmungText(sprache))),
    ueberschrift(worte.belehrung),
    ...belehrung.map(abschnitt),
    ueberschrift(agb.title),
    ...agb.abschnitte.map(abschnitt),
  ];
}
