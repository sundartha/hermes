import { HERKUNFT_LOCAL, parseDecimalToMicroCents, type Preiszeile } from "../begriffe/eingang.ts";

const SPALTE = Object.freeze({
  LAND: "ISO",
  HERKUNFT: "Origination Prefixes",
  ZIEL: "Destination Prefixes",
  PREIS: "Rate",
  JE_ANRUF: "Price Per Call",
  GENAU: "Exact Match",
});
const FELD = /,(?:"([^"]*(?:""[^"]*)*)"|([^",]*))/gy;
const VORWAHL = /^\d+$/;
const ZIELVORWAHL = /^[\dX]+$/;
const TRENNER = /[,;\s]+/;
const GENAU_WERTE: ReadonlyMap<string, boolean> = new Map([["YES", true], ["NO", false], ["", false]]);
const MIKRO_CENT_JE_MIKRO_USD = 100;

async function* textzeilen(stuecke: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let offen = "";
  for await (const stueck of stuecke) {
    const zeilen = (offen + decoder.decode(stueck, { stream: true })).split("\n");
    offen = zeilen.pop() ?? "";
    yield* zeilen;
  }
  offen += decoder.decode();
  if (offen) yield offen;
}

function felderVon(zeile: string): string[] | null {
  const text = `,${zeile.replace(/\r$/, "")}`;
  const treffer = [...text.matchAll(FELD)];
  const gelesen = treffer.reduce((laenge, [ganz]) => laenge + ganz.length, 0);
  if (gelesen !== text.length) return null;
  return treffer.map(([, zitiert, einfach = ""]) => (zitiert === undefined ? einfach : zitiert.replaceAll('""', '"')));
}

function herkunftVon(roh: string): string[] | null {
  const text = roh.trim();
  if (!text) return [];
  if (text === HERKUNFT_LOCAL) return [HERKUNFT_LOCAL];
  const vorwahlen = text.split(TRENNER);
  return vorwahlen.every((vorwahl) => VORWAHL.test(vorwahl)) ? vorwahlen : null;
}

function mikroUsdVon(preis: string, jeAnruf: string): number | null {
  const jeMinute = parseDecimalToMicroCents(preis);
  const zuschlag = jeAnruf.trim() ? parseDecimalToMicroCents(jeAnruf) : 0;
  if (jeMinute === null || zuschlag === null) return null;
  return Math.ceil((jeMinute + zuschlag) / MIKRO_CENT_JE_MIKRO_USD);
}

function leserFuer(kopfzeile: string): (zeile: string, nummer: number) => Preiszeile {
  const kopf = felderVon(kopfzeile);
  if (!kopf) throw new Error("Preisliste: Zeile 1 ist nicht lesbar");
  const stelle = (spalte: string): number => {
    const gefunden = kopf.indexOf(spalte);
    if (gefunden < 0) throw new Error(`Preisliste: Spalte „${spalte}“ fehlt`);
    return gefunden;
  };
  const land = stelle(SPALTE.LAND);
  const herkunft = stelle(SPALTE.HERKUNFT);
  const ziel = stelle(SPALTE.ZIEL);
  const preis = stelle(SPALTE.PREIS);
  const jeAnruf = stelle(SPALTE.JE_ANRUF);
  const genau = stelle(SPALTE.GENAU);

  return (zeile, nummer) => {
    const ungueltig = (was: string): Error => new Error(`Preisliste: Zeile ${nummer.toString()}: ${was}`);
    const felder = felderVon(zeile);
    if (felder?.length !== kopf.length) throw ungueltig("Felder passen nicht zur Kopfzeile");
    const feld = (spalte: number): string => felder[spalte] ?? "";

    const vorwahlen = herkunftVon(feld(herkunft));
    if (!vorwahlen) throw ungueltig(`„${SPALTE.HERKUNFT}“ ist ungültig`);
    const zielvorwahl = feld(ziel).trim();
    if (!ZIELVORWAHL.test(zielvorwahl)) throw ungueltig(`„${SPALTE.ZIEL}“ ist ungültig`);
    const mikroUsd = mikroUsdVon(feld(preis), feld(jeAnruf));
    if (mikroUsd === null) throw ungueltig(`„${SPALTE.PREIS}“ oder „${SPALTE.JE_ANRUF}“ ist kein Betrag`);
    const nurGenau = GENAU_WERTE.get(feld(genau).trim());
    if (nurGenau === undefined) throw ungueltig(`„${SPALTE.GENAU}“ ist ungültig`);
    return { land: feld(land).trim(), zielvorwahl, herkunft: vorwahlen, mikroUsd, genau: nurGenau };
  };
}

export async function* lesePreisliste(stuecke: AsyncIterable<Uint8Array>): AsyncGenerator<Preiszeile> {
  let lies: ReturnType<typeof leserFuer> | null = null;
  let nummer = 0;
  for await (const zeile of textzeilen(stuecke)) {
    nummer += 1;
    if (lies) yield lies(zeile, nummer);
    else lies = leserFuer(zeile);
  }
  if (nummer <= 1) throw new Error("Preisliste: die Datei enthält keine Preise");
}
