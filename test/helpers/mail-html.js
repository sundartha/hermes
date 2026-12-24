import assert from "node:assert/strict";

const LINK = /<a\b[^>]*\bhref=["']([^"']*)["'][^>]*>(.*?)<\/a>/gis;
const STIL = /\bstyle=(["'])(.*?)\1/i;
const ZELLE_DAVOR = /<td\b[^>]*>\s*$/i;
const ZELLE_MIT_TEXT = /(<td\b[^>]*>)([^<]*)<\/td>/gi;
const SPRACHE = /<html\b[^>]*\blang=["']([^"']*)["']/i;
const ZEILENWECHSEL = /<\/?(?:address|article|body|br|center|div|footer|h[1-6]|head|header|hr|html|li|main|p|section|table|tbody|td|th|title|tr|ul)\b[^>]*>/gi;
const ELEMENT = /<[a-z!/][^>]*>/gi;
const MASKIERT = /&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi;
const ZEICHEN = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const entmaskiert = (text) =>
  text.replaceAll(MASKIERT, (_, name) => ZEICHEN[name.toLowerCase()] ?? String.fromCodePoint(Number(name.slice(1).replace(/^x/i, "0x"))));

const sichtbar = (html) => entmaskiert(html.replaceAll(ELEMENT, "")).replaceAll(/\s+/g, " ").trim();

const stilAus = (element) => entmaskiert(STIL.exec(element)?.[2] ?? "");

export function liesHtml({ html }) {
  assert.equal(typeof html, "string", "die Mail hat keine HTML-Fassung");
  const umbrochen = html.replaceAll(/\s+/g, " ").replaceAll(ZEILENWECHSEL, "\n");
  const zeilen = umbrochen.split("\n").map(sichtbar);
  return {
    zeilen: zeilen.filter(Boolean),
    sprache: SPRACHE.exec(html)?.[1],
    links: [...html.matchAll(LINK)].map(({ 0: ganz, 1: ziel, 2: beschriftung, index }) => ({
      ziel: entmaskiert(ziel),
      beschriftung: sichtbar(beschriftung),
      stil: stilAus(ganz.slice(0, ganz.indexOf(">") + 1)),
      zellenStil: stilAus(ZELLE_DAVOR.exec(html.slice(0, index))?.[0] ?? ""),
    })),
    elemente: (html.match(ELEMENT) ?? []).map((element) => element.split(/[\s>]/, 1)[0].toLowerCase()),
  };
}

const KOPFDATEN = /<head\b[^>]*>.*?<\/head>/gis;
const VERSTECKT = /<(\w+)\b[^>]*\bstyle=["'][^"']*display:\s*none[^"']*["'][^>]*>.*?<\/\1>/gis;
const LINK_INS_NETZ = /<a\b[^>]*\bhref=["'](https?:[^"']*)["'][^>]*>(.*?)<\/a>/gis;
const BILD = /<img\b[^>]*>/gi;

export const ohneKopfdaten = (html) => html.replaceAll(KOPFDATEN, "");

export function sichtbareZeilen({ html }) {
  assert.equal(typeof html, "string", "die Mail hat keine HTML-Fassung");
  const mitZielen = ohneKopfdaten(html)
    .replaceAll(VERSTECKT, "")
    .replaceAll(LINK_INS_NETZ, (_, ziel, beschriftung) => `${beschriftung} ${ziel}`);
  return liesHtml({ html: mitZielen }).zeilen;
}

export function woerter(text) {
  const einheitlich = text.replaceAll("\u2011", "-").toUpperCase();
  const ohneDoppelpunkt = einheitlich.split(/\s+/).map((wort) => wort.replace(/:$/, ""));
  return ohneDoppelpunkt.filter((wort) => wort && wort !== "--");
}

export const zellen = ({ html }) =>
  [...html.matchAll(ZELLE_MIT_TEXT)].map(([, element, inhalt]) => ({ text: sichtbar(inhalt), stil: stilAus(element) }));

export const stilAngaben = (stil) =>
  stil
    .split(";")
    .map((angabe) => angabe.split(":").map((teil) => teil.trim().toLowerCase()))
    .filter(([name]) => name);

export const bilder = ({ html }) =>
  (html.match(BILD) ?? []).map((bild) => ({
    adresse: /\bsrc=["']([^"']*)["']/i.exec(bild)?.[1],
    alt: /\balt=["']([^"']*)["']/i.exec(bild)?.[1],
  }));

const ELEMENT_MIT_TEXT = /(<[a-z][^>]*>)([^<]*)/gi;
const SCHRIFTREGEL = /@font-face\s*\{([^}]*)\}/gi;

export const ohneAnfuehrung = (text) => text.trim().replaceAll(/^["']|["']$/g, "");

const eigenschaften = (stil) =>
  Object.fromEntries(
    stil.split(";").filter((angabe) => angabe.trim()).map((angabe) => {
      const [name, ...wert] = angabe.split(":");
      return [name.trim(), wert.join(":").trim()];
    }),
  );

export const elementeMitStil = ({ html }) =>
  [...html.matchAll(ELEMENT_MIT_TEXT)].map(([, element, text]) => ({ element, text: sichtbar(text), stil: eigenschaften(stilAus(element)) }));

export const eingebundeneSchriften = ({ html }) =>
  [...html.matchAll(SCHRIFTREGEL)].map(([, regel]) => {
    const { "font-family": familie = "", src = "" } = eigenschaften(regel);
    return { familie: ohneAnfuehrung(familie), adresse: ohneAnfuehrung(/url\(([^)]*)\)/i.exec(src)?.[1] ?? "") };
  });
