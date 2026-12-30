import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { buildSync } from "esbuild";

import { KAUFSEITEN, UNVERAENDERLICHER_ORDNER } from "./arten.mjs";

const URSPRUNG = "http://website.invalid";
const BAUBEFEHL = "PUBLIC_GATEWAY_URL=https://app.sundartha.com npm --prefix apps/web run build";
const HTML_KOMMENTAR = /<!--[\s\S]*?-->/g;
const PICTURE = /<picture\b[\s\S]*?<\/picture>/gi;
const QUELLE_IM_PICTURE = /<source\b[^>]*\bsrcset="([^"\s,]+)/i;
const LADENDES_ELEMENT = /<(script|img|link)\b((?:"[^"]*"|[^">])*)>/gi;
const MERKMAL = /([\w-]+)="([^"]*)"/g;
const LADENDE_LINKS = /(?:^|\s)(?:stylesheet|icon|preload|modulepreload)(?:\s|$)/i;
const SCHRIFT_REGEL = /@font-face\s*\{[^}]*\}/gi;
const SCHRIFTFAMILIE = /font-family\s*:([^;}]+)/i;
const TRENNER_IM_STYLESHEET = /["',:;{}()!]/;
const ZEICHENBEREICH = /unicode-range\s*:([^;}]+)/i;
const HEX = 16;
const LATEINISCHES_A = 0x41;

function seitendatei(ordner, seite) {
  return join(ordner, seite, "index.html");
}

function wieAmDesktop(picture) {
  const quelle = QUELLE_IM_PICTURE.exec(picture);
  return quelle ? `<img src="${quelle[1]}">` : picture;
}

function verweiseDerSeite(html) {
  const elemente = html.replace(HTML_KOMMENTAR, "").replace(PICTURE, wieAmDesktop).matchAll(LADENDES_ELEMENT);
  return [...elemente].flatMap(([, element, angaben]) => {
    const { src, href, rel = "", loading } = Object.fromEntries([...angaben.matchAll(MERKMAL)].map(([, name, wert]) => [name.toLowerCase(), wert]));
    if (element.toLowerCase() === "link") return LADENDE_LINKS.test(rel) && href ? [href] : [];
    return src && loading !== "lazy" ? [src] : [];
  });
}

function umfasstLatein(bereich) {
  const [von, bis = von] = bereich.trim().replace(/^U\+/i, "").split("-");
  return Number.parseInt(von.replaceAll("?", "0"), HEX) <= LATEINISCHES_A && Number.parseInt(bis.replaceAll("?", "F"), HEX) >= LATEINISCHES_A;
}

function hatLatein(regel) {
  const bereiche = ZEICHENBEREICH.exec(regel);
  return !bereiche || bereiche[1].split(",").some(umfasstLatein);
}

function angabenIn(css) {
  const teile = css.toLowerCase().split(TRENNER_IM_STYLESHEET);
  return teile.map((teil) => teil.trim()).filter(Boolean);
}

function istBenutzt(regel, angaben) {
  const [familie] = angabenIn(SCHRIFTFAMILIE.exec(regel)[1]);
  return angaben.some((angabe) => angabe === familie || angabe.endsWith(` ${familie}`));
}

function verweiseDesCodes(contents, loader) {
  const { metafile } = buildSync({ stdin: { contents, loader }, bundle: true, external: ["*"], format: "esm", metafile: true, write: false, logLevel: "silent" });
  return Object.values(metafile.inputs).flatMap(({ imports }) => imports.map(({ path }) => path));
}

const VERWEISE_JE_ENDUNG = Object.freeze({
  ".js": (inhalt) => verweiseDesCodes(inhalt, "js"),
  ".css": (inhalt) => verweiseDesCodes(inhalt.replace(SCHRIFT_REGEL, ""), "css"),
});

function pfadVon(datei) {
  return new URL(datei, URSPRUNG).pathname;
}

function liesDatei(ordner, datei) {
  return readFileSync(join(ordner, decodeURIComponent(pfadVon(datei))), "utf8");
}

function verweiseDerDatei(ordner, datei) {
  const verweise = VERWEISE_JE_ENDUNG[extname(pfadVon(datei))];
  return verweise ? verweise(liesDatei(ordner, datei)) : [];
}

function eigeneAdressen(verweise, basis) {
  const adressen = verweise.map((verweis) => new URL(verweis, `${URSPRUNG}${basis}`));
  const eigene = adressen.filter(({ origin }) => origin === URSPRUNG);
  return eigene.map(({ pathname, search }) => `${pathname}${search}`);
}

function benutzteSchriften(ordner, dateien) {
  const adressen = dateien.filter((datei) => extname(pfadVon(datei)) === ".css");
  const stylesheets = adressen.map((datei) => ({ datei, css: liesDatei(ordner, datei) }));
  const angaben = stylesheets.flatMap(({ css }) => angabenIn(css.replace(SCHRIFT_REGEL, "")));
  return stylesheets.flatMap(({ datei, css }) => {
    const regeln = (css.match(SCHRIFT_REGEL) ?? []).filter((regel) => hatLatein(regel) && istBenutzt(regel, angaben));
    return eigeneAdressen(verweiseDesCodes(regeln.join(""), "css"), datei);
  });
}

export function dateienDerSeite(ordner, seite) {
  const html = readFileSync(seitendatei(ordner, seite), "utf8");
  const dateien = new Set(eigeneAdressen(verweiseDerSeite(html), `${seite}/`.replace("//", "/")));
  for (const datei of dateien) {
    for (const adresse of eigeneAdressen(verweiseDerDatei(ordner, datei), datei)) dateien.add(adresse);
  }
  return [...new Set([...dateien, ...benutzteSchriften(ordner, [...dateien])])];
}

export function leseWebsite(ordner) {
  const seiten = Object.values(KAUFSEITEN);
  const fehlend = seiten.map((seite) => seitendatei(ordner, seite)).find((datei) => !existsSync(datei));
  if (fehlend) throw new Error(`Die gebaute Website fehlt (${fehlend}). Zuerst bauen: ${BAUBEFEHL}`);
  return Object.fromEntries(seiten.map((seite) => [seite, dateienDerSeite(ordner, seite)]));
}

export function unveraenderlicheDateien(website) {
  return [...new Set(Object.values(website).flat())].filter((datei) => datei.startsWith(UNVERAENDERLICHER_ORDNER));
}

export function zaehleDateien(website) {
  return new Set(Object.entries(website).flatMap(([seite, dateien]) => [seite, ...dateien])).size;
}
