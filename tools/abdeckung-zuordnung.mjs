import { pathToFileURL } from "node:url";

const OHNE_ANHANG = /[?#].*$/;

const imNullBereich = (anfang) => ({ ranges }) => ranges.some(({ count, startOffset, endOffset }) => count === 0 && startOffset < anfang && anfang < endOffset);

export function ausgefuehrteStellen(prozesse, stellen) {
  return Object.entries(stellen)
    .filter(([, { datei, offset }]) => {
      const adresse = pathToFileURL(datei).href;
      return prozesse.some((skripte) => skripte.some(({ url, functions }) => url.replace(OHNE_ANHANG, "") === adresse && !functions.some(imNullBereich(offset))));
    })
    .map(([kennung]) => kennung);
}
