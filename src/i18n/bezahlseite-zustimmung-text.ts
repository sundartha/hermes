import { widerrufZustimmungText } from "./widerruf-zustimmung-text.ts";

const AGB = Object.freeze({
  de: "Ich stimme den [AGB](https://sundartha.com/agb) zu.",
  en: "I agree to the [Terms and Conditions](https://sundartha.com/legal/terms).",
});

export function bezahlseiteZustimmungText(sprache: "de" | "en"): string {
  return `${widerrufZustimmungText(sprache)} ${AGB[sprache]}`;
}
