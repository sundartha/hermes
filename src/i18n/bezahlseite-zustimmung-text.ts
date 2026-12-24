import { widerrufZustimmungText } from "./widerruf-zustimmung-text.ts";

const NUR_PRIVAT_UND_AGB = Object.freeze({
  de: "Ich nutze Hermes privat, nicht für ein Unternehmen, und stimme den [AGB](https://sundartha.com/agb) zu.",
  en:
    "I use Hermes for private purposes, not for a business, " +
    "and I agree to the [Terms and Conditions](https://sundartha.com/legal/terms).",
});

export function bezahlseiteZustimmungText(sprache: "de" | "en"): string {
  return `${widerrufZustimmungText(sprache)} ${NUR_PRIVAT_UND_AGB[sprache]}`;
}
