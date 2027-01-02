import { letztesKurzesWortAnbinden } from "./satzende.js";
import { silbenTrennbar } from "./silben.js";

export const UMBRUCH_IN_ADRESSE = /(?<=[/@])(?=\w)|(?=\.)|(?<=[a-z]{3})(?=[a-z]{3})/;

const LEERRAUM = /[ \t\r\n]+/g;
const HTML_TAG = /(<[^>]+>)/;
const TEXT_EINES_MAILVERWEISES = /(?<=<a [^>]*href="mailto:[^>]*>)[^<]+/g;
const UMBRUCH_VOR_DER_ENDUNG_AM_ABSATZENDE = /<wbr>(?=\.\w+<\/a>\.?$)/;

const adresseUmbrechbar = (adresse) => adresse.split(UMBRUCH_IN_ADRESSE).join("<wbr>");

function adressenUmbrechbar(html) {
  return html.replace(TEXT_EINES_MAILVERWEISES, adresseUmbrechbar).replace(UMBRUCH_VOR_DER_ENDUNG_AM_ABSATZENDE, "");
}

export function fliesstext(html, lang) {
  const einzeilig = html.replace(LEERRAUM, " ").trim();
  const teile = einzeilig.split(HTML_TAG).map((teil) => (HTML_TAG.test(teil) ? teil : silbenTrennbar(teil, lang)));
  const schluss = letztesKurzesWortAnbinden(teile.pop());
  return adressenUmbrechbar([...teile, schluss].join(""));
}
