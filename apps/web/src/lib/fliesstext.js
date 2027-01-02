import { UMBRUCH_IN_ADRESSE } from "./adressumbruch.js";
import { kurzesLetztesWortHalten } from "./satzende.js";
import { silbenTrennbar } from "./silben.js";

const MAILADRESSE_TAG_ODER_TEXT = /(?<verweis><a [^>]*href="mailto:[^>]*>)(?<adresse>[^<]+)|<[^>]*>|(?<text>[^<]+)/g;
const TEXT_AM_ENDE = /[^<>]+$/;

export function ruhigerFliesstext(html, lang) {
  return html
    .trim()
    .replace(MAILADRESSE_TAG_ODER_TEXT, (stueck, ...rest) => {
      const { verweis, adresse, text } = rest.at(-1);
      if (adresse) return verweis + adresse.split(UMBRUCH_IN_ADRESSE).join("<wbr>");
      return text ? silbenTrennbar(text, lang) : stueck;
    })
    .replace(TEXT_AM_ENDE, kurzesLetztesWortHalten);
}
