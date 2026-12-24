import { EINRICHTUNG_RUFNUMMER, findPlan } from "../begriffe/plans.ts";
import { RECHTSTEXTE } from "../i18n/rechtstexte.ts";
import { widerrufZustimmungText } from "../i18n/widerruf-zustimmung-text.ts";
import { datumFormat } from "./cancellation-mail.ts";
import { aboEnde } from "./kundenmail-abo-vorlagen.ts";
import type { OffeneKundenmail } from "./kundenmail-lauf.ts";
import { gestalteKundenmail, type Baustein, type Mailtext, type Sprache } from "./kundenmail-gestaltung.ts";

interface VertragsDaten {
  sprache: Sprache;
  planSlug: string | null;
  vertragsschlussAt: Date;
}

const CENT_JE_EURO = 100;
const CENT_STELLEN = 2;

function betrag(cent: number, sprache: Sprache): string {
  const zahl = (cent / CENT_JE_EURO).toFixed(CENT_STELLEN);
  return sprache === "de" ? `${zahl.replace(".", ",")} €` : `€${zahl}`;
}

const KUNDENBEREICH = "https://sundartha.com/app";

const WORTE = {
  de: {
    betreff: "Dein Vertrag mit Hermes",
    vorschau: "Dein Abo läuft. Hier ist alles, was wir vereinbart haben.",
    titel: "Dein Vertrag mit Hermes.",
    schild: ["SOKRATES", "Wusste, dass er nichts weiß. Las deshalb auch die AGB."],
    anrede: "Hallo,",
    einleitung: "dein Abo läuft. Hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
    tarif: (name: string) => ["Tarif", `Hermes ${name}`] as const,
    datum: (datum: string) => ["Vertragsschluss", datum] as const,
    preis: (preis: string) => ["Preis", `${preis} im Monat`] as const,
    einrichtung: (preis: string) => ["Einrichtung, einmalig", preis] as const,
    enthalten: (nummern: number, minuten: number) =>
      ["Enthalten", `${String(nummern)} Rufnummer, ${String(minuten)} Gesprächsminuten im Monat`] as const,
    laufzeit: ["Laufzeit", "1 Monat, verlängert sich monatlich"],
    kuendigen: ["Kündigen", "jederzeit zum Ende des Zeitraums"],
    gutschein: "Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
    knopf: "Zum Kundenbereich",
    zustimmungTitel: "Beginn vor Ende der Widerrufsfrist",
    zustimmung: "Beim Kauf hast du erklärt:",
    zitat: (text: string) => `„${text}“`,
    belehrung: "Widerrufsbelehrung",
  },
  en: {
    betreff: "Your Hermes contract",
    vorschau: "Your subscription is running. Here is everything we agreed.",
    titel: "Your Hermes contract.",
    schild: ["SOCRATES", "Knew that he knew nothing. So he read the terms."],
    anrede: "Hello,",
    einleitung: "your subscription is running. Here is everything we agreed. Please keep this email.",
    tarif: (name: string) => ["Plan", `Hermes ${name}`] as const,
    datum: (datum: string) => ["Date of contract", datum] as const,
    preis: (preis: string) => ["Price", `${preis} per month`] as const,
    einrichtung: (preis: string) => ["Set-up, one-off", preis] as const,
    enthalten: (nummern: number, minuten: number) =>
      ["Included", `${String(nummern)} phone number, ${String(minuten)} call minutes per month`] as const,
    laufzeit: ["Term", "1 month, renews monthly"],
    kuendigen: ["Cancellation", "any time, effective at the end of the billing period"],
    gutschein: "If you redeemed a voucher, the amount actually charged is shown on your invoice.",
    knopf: "Go to your account",
    zustimmungTitel: "Start before the withdrawal period ends",
    zustimmung: "When purchasing you declared:",
    zitat: (text: string) => `“${text}”`,
    belehrung: "Instructions on withdrawal",
  },
} as const;

const absatz = (text: string): Baustein => ({ art: "absatz", text });
const ueberschrift = (text: string): Baustein => ({ art: "ueberschrift", text });
const abschnitt = (inhalt: { heading: string; text: string }): Baustein => ({ art: "abschnitt", ...inhalt });

export function vertragsbestaetigung({ sprache, planSlug, vertragsschlussAt }: VertragsDaten): Mailtext {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) throw new Error(`Tarif ${String(planSlug)} unbekannt`);
  const worte = WORTE[sprache];
  const { belehrung, agb } = RECHTSTEXTE[sprache];
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "socrates",
    schild: worte.schild,
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          worte.tarif(plan.name),
          worte.datum(datumFormat(sprache, false).format(vertragsschlussAt)),
          worte.preis(betrag(plan.amountCents, sprache)),
          worte.einrichtung(betrag(EINRICHTUNG_RUFNUMMER.amountCents, sprache)),
          worte.enthalten(plan.numberCount, plan.includedMinutes),
          worte.laufzeit,
          worte.kuendigen,
        ],
      },
      absatz(worte.gutschein),
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
      ueberschrift(worte.zustimmungTitel),
      absatz(worte.zustimmung),
      absatz(worte.zitat(widerrufZustimmungText(sprache))),
      ueberschrift(worte.belehrung),
      ...belehrung.map(abschnitt),
      ueberschrift(agb.title),
      ...agb.abschnitte.map(abschnitt),
      ...(agb.note ? [absatz(agb.note)] : []),
    ],
  });
}

export const VORLAGEN: Readonly<Record<string, (zeile: OffeneKundenmail) => Mailtext>> = Object.freeze({
  vertrag: vertragsbestaetigung,
  abo_ende: aboEnde,
});
