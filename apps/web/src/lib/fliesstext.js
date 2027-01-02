import { UMBRUCH_IN_ADRESSE } from "./adressumbruch.js";
import { kurzesLetztesWortHalten } from "./satzende.js";
import { silbenTrennbar } from "./silben.js";

// In der Einleitung nie mitten im Namen: „kont“ und „akt@“ auf zwei Zeilen sieht dort zerrissen aus.
const NUR_AN_ZEICHEN = /(?<=[/@])(?=\w)|(?=\.)/;
const MAILADRESSE_TAG_ODER_TEXT = /(?<verweis><a [^>]*href="mailto:[^>]*>)(?<adresse>[^<]+)|<[^>]*>|(?<text>[^<]+)/g;
const TEXT_AM_ENDE = /[^<>]+$/;

export function ruhigerFliesstext(html, lang, adresseGanz = false) {
  const umbruch = adresseGanz ? NUR_AN_ZEICHEN : UMBRUCH_IN_ADRESSE;
  return html
    .trim()
    .replace(MAILADRESSE_TAG_ODER_TEXT, (stueck, ...rest) => {
      const { verweis, adresse, text } = rest.at(-1);
      if (adresse) return verweis + adresse.split(umbruch).join("<wbr>");
      return text ? silbenTrennbar(text, lang) : stueck;
    })
    .replace(TEXT_AM_ENDE, kurzesLetztesWortHalten);
}
