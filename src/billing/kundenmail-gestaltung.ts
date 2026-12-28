import { z } from "zod";
import { KONTAKT_ADRESSE } from "../begriffe/eingang.ts";
import { escapeXml } from "../utils/eingang.ts";

export type Sprache = "de" | "en";

export interface Mailtext {
  subject: string;
  text: string;
  html: string;
}

export type Bueste = "alexander" | "aphrodite" | "caesar" | "marcus" | "napoleon" | "socrates";

export type Baustein =
  | { art: "absatz"; text: string }
  | { art: "daten"; zeilen: readonly (readonly [string, string])[] }
  | { art: "knopf"; text: string; ziel: string }
  | { art: "ueberschrift"; text: string }
  | { art: "abschnitt"; heading: string; text: string };

export interface Mailbeschreibung {
  sprache: Sprache;
  betreff: string;
  vorschau: string;
  titel: string;
  bueste: Bueste;
  schild?: readonly [name: string, satz: string];
  inhalt: readonly Baustein[];
}

const CENT_JE_EURO = 100;
const CENT_STELLEN = 2;

export const KUNDENBEREICH = "https://app.sundartha.com/app";

export function betrag(cent: number, sprache: Sprache): string {
  const zahl = (cent / CENT_JE_EURO).toFixed(CENT_STELLEN);
  return sprache === "de" ? `${zahl.replace(".", ",")} €` : `€${zahl}`;
}

const GANZE_ZAHL = z.number().int();
const PREIS_DATEN = z.object({ preisCents: GANZE_ZAHL.nullish().catch(null) });

const PREIS_WORTE = {
  de: (preis: string) => ["Preis", `${preis} im Monat`] as const,
  en: (preis: string) => ["Price", `${preis} per month`] as const,
};

export function preiszeile(daten: Record<string, unknown>, sprache: Sprache): readonly (readonly [string, string])[] {
  const { preisCents } = PREIS_DATEN.parse(daten);
  return preisCents == null ? [] : [PREIS_WORTE[sprache](betrag(preisCents, sprache))];
}

export const absatz = (text: string): Baustein => ({ art: "absatz", text });

const FIRMA = "Sundartha UG (haftungsbeschränkt)";

interface Fuss {
  anschrift: string;
  links: readonly (readonly [name: string, ziel: string])[];
}

const FUSS: Readonly<Record<Sprache, Fuss>> = Object.freeze({
  de: {
    anschrift: "Poststraße 3, 40667 Meerbusch, Deutschland",
    links: [
      ["Impressum", "https://sundartha.com/impressum"],
      ["Datenschutz", "https://sundartha.com/datenschutz"],
    ],
  },
  en: {
    anschrift: "Poststraße 3, 40667 Meerbusch, Germany",
    links: [
      ["Legal notice", "https://sundartha.com/legal/imprint"],
      ["Privacy", "https://sundartha.com/legal/privacy"],
    ],
  },
});

const BILDER = "https://sundartha.com/mail/";
const SCHRIFTEN = "https://sundartha.com/assets/fonts/";
const SERIF = "'Instrument Serif',Georgia,'Times New Roman',serif";
const SANS = "'Space Grotesk','Helvetica Neue',Helvetica,Arial,sans-serif";
const STIL = `@font-face{font-family:'Instrument Serif';src:url(${SCHRIFTEN}jizBRFtNs2ka5fXjeivQ4LroWlx-6zUTjnTLgNs.woff2) format('woff2')}
@font-face{font-family:'Space Grotesk';font-weight:300 700;src:url(${SCHRIFTEN}V8mDoQDjQSkFtoMM3T6r8E7mPbF4C_k3HqU.woff2) format('woff2')}
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:480px){.rand{padding-left:22px!important;padding-right:22px!important}.titel{font-size:36px!important}.kopf{padding-left:22px!important}.bueste,.b-zelle{width:138px!important}.schild{font-size:12px!important}.knopf a{display:block!important;text-align:center!important}.knopf{width:100%!important}}
@media (max-width:350px){.titel{font-size:32px!important}.bueste,.b-zelle{width:112px!important}}
@media (prefers-color-scheme:dark){.wand{background:#1d1013!important}.t{color:#efe7d8!important}.l{color:#c8b9a9!important}.linie{border-color:#4d3238!important}.link{color:#e7b9a6!important}}`;

const alsSichtbarerText = (text: string): string => escapeXml(text.replaceAll("E-Mail", "E\u2011Mail"));

function tabellenzeile([name, wert]: readonly [string, string], letzte: boolean): string {
  const linie = `border-top:1px solid #cfc2ac;${letzte ? "border-bottom:1px solid #cfc2ac;" : ""}`;
  return `<tr><td class="l linie" valign="top" style="padding:11px 16px 11px 0;${linie}font:400 15px/1.45 ${SANS};color:#6a5d4f">${alsSichtbarerText(name)}</td><td class="t linie" align="right" valign="top" style="padding:11px 0;${linie}font:500 15px/1.45 ${SANS};color:#1e1b17;word-break:break-word">${escapeXml(wert)}</td></tr>`;
}

function alsHtml(baustein: Baustein): string {
  switch (baustein.art) {
    case "absatz":
      return `<p class="t" style="margin:0 0 18px;font:400 16px/1.6 ${SANS};color:#1e1b17">${alsSichtbarerText(baustein.text)}</p>`;
    case "daten": {
      const zeilen = baustein.zeilen.map((zeile, i) => tabellenzeile(zeile, i === baustein.zeilen.length - 1));
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px">${zeilen.join("")}</table>`;
    }
    case "knopf":
      return `<table role="presentation" class="knopf" cellpadding="0" cellspacing="0" style="margin:6px 0 26px"><tr><td style="background:#55222e;border-right:4px solid #c9993f;border-bottom:4px solid #c9993f"><a href="${escapeXml(baustein.ziel)}" style="display:inline-block;padding:15px 26px;font:600 16px/1.2 ${SANS};color:#efe7d8;text-decoration:none">${alsSichtbarerText(baustein.text)}</a></td></tr></table>`;
    case "ueberschrift":
      return `<h2 class="t" style="margin:34px 0 12px;font:400 26px/1.2 ${SERIF};color:#1e1b17">${alsSichtbarerText(baustein.text)}</h2>`;
    case "abschnitt":
      return `<h3 class="t" style="margin:20px 0 4px;font:600 14px/1.4 ${SANS};color:#1e1b17">${alsSichtbarerText(baustein.heading)}</h3><p class="t" style="margin:0;font:400 14px/1.6 ${SANS};color:#1e1b17">${alsSichtbarerText(baustein.text).replaceAll("\n", "<br>")}</p>`;
  }
}

function schildHtml([name, satz]: readonly [string, string]): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0"><tr><td class="schild" style="background:#efe7d8;border-right:5px solid #2c1118;border-bottom:5px solid #2c1118;padding:10px 14px 11px;font:400 13px/1.45 ${SANS};color:#4a4138"><b style="font-weight:700;letter-spacing:.06em;color:#1e1b17">${alsSichtbarerText(name)}</b><br>${alsSichtbarerText(satz)}</td></tr></table>`;
}

function dokument({ sprache, betreff, vorschau, titel, bueste, schild, inhalt }: Mailbeschreibung): string {
  const { anschrift, links } = FUSS[sprache];
  const fusslinks = links.map(([name, ziel]) => `<a href="${ziel}" style="color:#efe7d8">${name}</a>`).join(" &nbsp; ");
  return `<!DOCTYPE html>
<html lang="${sprache}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${alsSichtbarerText(betreff)}</title><style>${STIL}</style></head>
<body class="wand" style="margin:0;padding:0;background:#efe7d8">
<div style="display:none;max-height:0;overflow:hidden">${alsSichtbarerText(vorschau)}</div>
<table role="presentation" class="wand" width="100%" cellpadding="0" cellspacing="0" style="background:#efe7d8"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td height="7" style="height:7px;font-size:0;line-height:0;background:#c9993f"></td></tr><tr><td height="3" style="height:3px;font-size:0;line-height:0;background:#efe7d8"></td></tr><tr><td height="7" style="height:7px;font-size:0;line-height:0;background:#8f3a2c"></td></tr><tr><td height="2" style="height:2px;font-size:0;line-height:0;background:#efe7d8"></td></tr>
<tr><td style="background:#55222e"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td class="kopf" valign="top" style="padding:26px 0 30px 40px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td valign="bottom" style="padding-right:8px"><img src="${BILDER}fluegel.png" width="22" alt="" style="display:block;border:0"></td><td valign="bottom" style="font:400 28px/1 ${SERIF};color:#efe7d8;white-space:nowrap">Hermes</td></tr></table>
<h1 class="titel" style="margin:38px 0 0;font:400 54px/1.02 ${SERIF};letter-spacing:-.01em;color:#efe7d8">${alsSichtbarerText(titel)}</h1>
${schild ? schildHtml(schild) : ""}
</td>
<td class="b-zelle" valign="bottom" align="right" width="235" style="width:235px;padding-top:34px"><img class="bueste" src="${BILDER}bueste-${bueste}.png" width="235" alt="" style="display:block;border:0;height:auto"></td>
</tr></table></td></tr>
<tr><td style="background:#2c1118;font-size:0;line-height:0"><img src="${BILDER}fliesen.png" width="600" alt="" style="display:block;border:0;width:100%;height:auto"></td></tr>
<tr><td class="rand" style="padding:36px 40px 22px">${inhalt.map(alsHtml).join("\n")}</td></tr>
<tr><td class="rand" style="background:#2c1118;padding:24px 40px 28px;font:400 13px/1.7 ${SANS};color:#c8b9a9">${FIRMA}<br>${anschrift}<br><a href="mailto:${KONTAKT_ADRESSE}" style="color:#efe7d8">${KONTAKT_ADRESSE}</a><br>${fusslinks}</td></tr>
</table></td></tr></table></body></html>`;
}

function alsText(baustein: Baustein): string {
  switch (baustein.art) {
    case "absatz":
      return baustein.text;
    case "daten":
      return baustein.zeilen.map(([name, wert]) => `${name}: ${wert}`).join("\n");
    case "knopf":
      return `${baustein.text}:\n${baustein.ziel}`;
    case "ueberschrift":
      return `\n${baustein.text.toUpperCase()}`;
    case "abschnitt":
      return `${baustein.heading}\n${baustein.text}`;
  }
}

export function gestalteKundenmail(beschreibung: Mailbeschreibung): Mailtext {
  const { sprache, betreff, titel, inhalt } = beschreibung;
  const { anschrift, links } = FUSS[sprache];
  const fuss = ["--", FIRMA, anschrift, KONTAKT_ADRESSE, ...links.map((link) => link.join(": "))];
  const text = [titel, ...inhalt.map(alsText), fuss.join("\n")].join("\n\n");
  return { subject: betreff, text, html: dokument(beschreibung) };
}
