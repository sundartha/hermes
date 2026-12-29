import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { KONTAKT_ADRESSE } from "../begriffe/eingang.ts";
import { widerrufZustimmungText } from "../i18n/eingang.ts";
import { FIRMA, FUSS, absatz, type Anhang, type Baustein, type Sprache } from "./kundenmail-gestaltung.ts";
import { RECHTSTEXTE } from "./rechtstexte.ts";

const WORTE = {
  de: {
    dateiname: "Hermes Widerrufsbelehrung und AGB.pdf",
    hinweis:
      "Die Widerrufsbelehrung und unsere AGB hängen als PDF an dieser E-Mail. Darin steht auch, dass wir auf deinen Wunsch sofort loslegen.",
    titel: "Widerrufsbelehrung und AGB",
    zustimmungTitel: "Beginn vor Ende der Widerrufsfrist",
    zustimmung: "Beim Kauf hast du erklärt:",
    zitat: (text: string) => `„${text}“`,
    belehrung: "Widerrufsbelehrung",
  },
  en: {
    dateiname: "Hermes withdrawal and terms.pdf",
    hinweis:
      "The instructions on withdrawal and our terms are attached to this email as a PDF. It also records that we start right away at your request.",
    titel: "Withdrawal and terms",
    zustimmungTitel: "Start before the withdrawal period ends",
    zustimmung: "When purchasing you declared:",
    zitat: (text: string) => `“${text}”`,
    belehrung: "Instructions on withdrawal",
  },
} as const;

const schrift = (datei: string): string => fileURLToPath(new URL(`./schriften/${datei}`, import.meta.url));
const SERIF = schrift("InstrumentSerif-Regular.ttf");
const SANS = schrift("SpaceGrotesk-Regular.ttf");
const SANS_FETT = schrift("SpaceGrotesk-SemiBold.ttf");

const TINTE = "#1e1b17";
const BORDEAUX = "#55222e";
const GOLD = "#c9993f";
const GRAU = "#6a5d4f";

interface Stil {
  schrift: string;
  groesse: number;
  farbe: string;
  zeilenabstand: number;
  davor: number;
  mindestplatz: number;
  linie: boolean;
}

const STILE = {
  marke: { schrift: SERIF, groesse: 20, farbe: BORDEAUX, zeilenabstand: 0, davor: 0, mindestplatz: 0, linie: false },
  titel: { schrift: SERIF, groesse: 34, farbe: TINTE, zeilenabstand: 0, davor: 18, mindestplatz: 0, linie: true },
  ueberschrift: { schrift: SERIF, groesse: 20, farbe: BORDEAUX, zeilenabstand: 3, davor: 22, mindestplatz: 90, linie: false },
  abschnitt: { schrift: SANS_FETT, groesse: 10.5, farbe: TINTE, zeilenabstand: 2, davor: 9, mindestplatz: 48, linie: false },
  text: { schrift: SANS, groesse: 9.5, farbe: TINTE, zeilenabstand: 2.5, davor: 0, mindestplatz: 0, linie: false },
  fuss: { schrift: SANS, groesse: 8.5, farbe: GRAU, zeilenabstand: 2, davor: 18, mindestplatz: 48, linie: true },
} satisfies Record<string, Stil>;

type Zeile = readonly [stil: keyof typeof STILE, text: string];

const RAND = 52;
const LINIE = { abstand: 8, staerke: 2 } as const;
const UNVERAENDERLICHES_DATUM = new Date(0);

function zeilenVon(sprache: Sprache): readonly Zeile[] {
  const worte = WORTE[sprache];
  const { belehrung, agb } = RECHTSTEXTE[sprache];
  const abschnitt = ({ heading, text }: { heading: string; text: string }): Zeile[] => [
    ["abschnitt", heading],
    ["text", text],
  ];
  return [
    ["marke", "Hermes"],
    ["titel", worte.titel],
    ["ueberschrift", worte.zustimmungTitel],
    ["text", worte.zustimmung],
    ["text", worte.zitat(widerrufZustimmungText(sprache))],
    ["ueberschrift", worte.belehrung],
    ...belehrung.flatMap(abschnitt),
    ["ueberschrift", agb.title],
    ...agb.abschnitte.flatMap(abschnitt),
    ["fuss", [FIRMA, FUSS[sprache].anschrift, KONTAKT_ADRESSE].join("\n")],
  ];
}

function schreiben(pdf: PDFKit.PDFDocument, [name, text]: Zeile): void {
  const { schrift: datei, groesse, farbe, zeilenabstand, davor, mindestplatz, linie } = STILE[name];
  const { width, height } = pdf.page;
  if (pdf.y + davor + mindestplatz > height - RAND) pdf.addPage();
  if (linie) pdf.rect(RAND, pdf.y + LINIE.abstand, width - RAND - RAND, LINIE.staerke).fill(GOLD);
  pdf.font(datei, groesse).fillColor(farbe);
  pdf.text(text, RAND, pdf.y + davor, { lineGap: zeilenabstand });
}

function pdfErzeugen(sprache: Sprache): string {
  const pdf = new PDFDocument({
    size: "A4",
    margin: RAND,
    lang: sprache,
    displayTitle: true,
    info: { Title: WORTE[sprache].titel, Author: FIRMA, CreationDate: UNVERAENDERLICHES_DATUM },
  });
  for (const zeile of zeilenVon(sprache)) schreiben(pdf, zeile);
  pdf.end();
  return z.instanceof(Buffer).parse(pdf.read()).toString("base64");
}

const erzeugt = new Map<Sprache, Anhang>();

export function rechtsanhang(sprache: Sprache): Anhang {
  const vorhanden = erzeugt.get(sprache);
  if (vorhanden) return vorhanden;
  const anhang = Object.freeze({ name: WORTE[sprache].dateiname, inhalt: pdfErzeugen(sprache) });
  erzeugt.set(sprache, anhang);
  return anhang;
}

export const hinweisAufRechtsanhang = (sprache: Sprache): Baustein => absatz(WORTE[sprache].hinweis);
