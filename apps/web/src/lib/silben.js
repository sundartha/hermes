import hyphenDe from "hyphen/de/index.js";
import hyphenEn from "hyphen/en-gb/index.js";

const STUECK = /\S+/g;
const ADRESSE_ODER_NAME = /[\p{L}\d][._@][\p{L}\d]/u;
const LANGES_WORT = /\p{L}{5,}/gu;
const ABKUERZUNG = /\p{Lu}{2}/u;
const DEUTSCHE_BUCHSTABEN = /[äöüß]/i;
const NACH_DEM_ERSTEN_BUCHSTABEN = /(?<=^\p{L})\u00AD/u;
const VOR_DEM_LETZTEN_BUCHSTABEN = /\u00AD(?=\p{L}$)/u;
const VOR_DEN_LETZTEN_ZWEI_BUCHSTABEN = /\u00AD(?=\p{L}(?:\u00AD?\p{L})?$)/gu;
const DEUTSCH = { trenne: hyphenDe.hyphenateSync, zuKurzesEnde: VOR_DEM_LETZTEN_BUCHSTABEN };
const ENGLISCH = { trenne: hyphenEn.hyphenateSync, zuKurzesEnde: VOR_DEN_LETZTEN_ZWEI_BUCHSTABEN };

function wortTrennbar(wort, lang) {
  if (ABKUERZUNG.test(wort)) return wort;
  const { trenne, zuKurzesEnde } = lang === "de" || DEUTSCHE_BUCHSTABEN.test(wort) ? DEUTSCH : ENGLISCH;
  return trenne(wort).replace(NACH_DEM_ERSTEN_BUCHSTABEN, "").replace(zuKurzesEnde, "");
}

export function silbenTrennbar(text, lang) {
  return text.replace(STUECK, (stueck) =>
    ADRESSE_ODER_NAME.test(stueck) ? stueck : stueck.replace(LANGES_WORT, (wort) => wortTrennbar(wort, lang)),
  );
}
