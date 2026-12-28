import { eintrag, feld } from "./ist-objekt.ts";
import { primaryLanguage } from "./uebersetzung.ts";

const DATUM: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const DATUM_UND_UHRZEIT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

const WER_SCHLUESSEL: Readonly<Record<string, string>> = {
  assistant: "Your assistant",
  customer: "You",
  counterparty: "Other party",
};

interface Schritt {
  what: string;
  who: string | undefined;
  until: string;
}

interface SchrittKnoten {
  textContent: string | null;
  className: string;
  firstChild: object | null;
  appendChild(kind: object): unknown;
  removeChild(kind: object): unknown;
}

export interface SchrittSeite<Knoten extends SchrittKnoten> {
  doc: { documentElement: { lang: string }; createElement(name: string): Knoten };
  beschrifte(knoten: Knoten, schluessel: string): void;
}

export function nextStepTime(at: string, sprache: string | undefined): string {
  const nurTag = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at);
  if (nurTag) {
    const [, jahr = "", monat = "", tag = ""] = nurTag;
    return new Date(Number(jahr), Number(monat) - 1, Number(tag)).toLocaleDateString(sprache, DATUM);
  }
  const datum = new Date(at);
  if (Number.isNaN(datum.getTime())) return at;
  return datum.toLocaleString(sprache, DATUM_UND_UHRZEIT);
}

function alsSchritt(wert: unknown): Schritt[] {
  const what = feld(wert, "what");
  if (typeof what !== "string" || what.trim().length === 0) return [];
  const until = feld(wert, "until");
  return [{ what, who: eintrag(WER_SCHLUESSEL, feld(wert, "who")), until: typeof until === "string" ? until : "" }];
}

function lesbareSchritte(daten: unknown): Schritt[] {
  const roh = feld(daten, "next_steps");
  return Array.isArray(roh) ? roh.flatMap(alsSchritt) : [];
}

export function anzahlSchritte(daten: unknown): number {
  return lesbareSchritte(daten).length;
}

export function ohneSchritte(daten: unknown): boolean {
  return anzahlSchritte(daten) === 0 && feld(daten, "no_next_steps") === true;
}

function neu<Knoten extends SchrittKnoten>({ doc }: SchrittSeite<Knoten>, name: string, klasse: string): Knoten {
  const knoten = doc.createElement(name);
  knoten.className = klasse;
  return knoten;
}

function schrittZeile<Knoten extends SchrittKnoten>(seite: SchrittSeite<Knoten>, { what, who, until }: Schritt): Knoten {
  const zeile = neu(seite, "div", "schritt");
  const text = neu(seite, "span", "was");
  text.textContent = what;
  zeile.appendChild(text);
  if (who) {
    const wer = neu(seite, "span", "wer");
    seite.beschrifte(wer, who);
    zeile.appendChild(wer);
  }
  if (until) {
    const wann = neu(seite, "span", "wann");
    wann.textContent = nextStepTime(until, primaryLanguage(seite.doc.documentElement.lang) || undefined);
    zeile.appendChild(wann);
  }
  return zeile;
}

function keineSchritte<Knoten extends SchrittKnoten>(seite: SchrittSeite<Knoten>): Knoten {
  const zeile = neu(seite, "div", "schritt");
  const text = neu(seite, "span", "was");
  seite.beschrifte(text, "No next steps");
  zeile.appendChild(text);
  return zeile;
}

export function zeigeNaechsteSchritte<Knoten extends SchrittKnoten>(seite: SchrittSeite<Knoten>, liste: Knoten, daten: unknown): boolean {
  while (liste.firstChild) liste.removeChild(liste.firstChild);
  const zeilen = lesbareSchritte(daten).map((schritt) => schrittZeile(seite, schritt));
  if (ohneSchritte(daten)) zeilen.push(keineSchritte(seite));
  for (const zeile of zeilen) liste.appendChild(zeile);
  return zeilen.length > 0;
}
