import { EINRICHTUNG_RUFNUMMER, findPlan } from "../begriffe/plans.ts";
import { RECHTSTEXTE } from "../i18n/rechtstexte.ts";
import { widerrufZustimmungText } from "../i18n/widerruf-zustimmung-text.ts";
import { datumFormat } from "./cancellation-mail.ts";

type Sprache = "de" | "en";

export interface VertragsDaten {
  sprache: Sprache;
  planSlug: string | null;
  vertragsschlussAt: Date;
}

export interface Mailtext {
  subject: string;
  text: string;
}

const CENT_JE_EURO = 100;
const CENT_STELLEN = 2;

function betrag(cent: number, sprache: Sprache): string {
  const zahl = (cent / CENT_JE_EURO).toFixed(CENT_STELLEN);
  return sprache === "de" ? `${zahl.replace(".", ",")} €` : `€${zahl}`;
}

const WORTE = {
  de: {
    subject: "Deine Vertragsbestätigung",
    kopf: "Vielen Dank für deinen Kauf. Hiermit bestätigen wir deinen Vertrag mit folgendem Inhalt:",
    tarif: (name: string) => `Tarif: ${name}`,
    preis: (preis: string) => `Preis laut Tarif: ${preis} pro Monat`,
    minuten: (minuten: number) => `Enthaltene Gesprächsminuten: ${String(minuten)} Minuten pro Monat`,
    einrichtung: (preis: string) => `Einrichtung der Rufnummer: ${preis}, einmalig`,
    datum: (datum: string) => `Datum des Vertragsschlusses: ${datum}`,
    gutschein: "Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
    laufzeit: "Laufzeit, Verlängerung und Kündigung des Vertrags regeln die unten abgedruckten Allgemeinen Geschäftsbedingungen.",
    zustimmung: "Beim Kauf hast du erklärt:",
    anbieter: "Anbieter und Kontakt",
  },
  en: {
    subject: "Your contract confirmation",
    kopf: "Thank you for your purchase. We hereby confirm your contract with the following content:",
    tarif: (name: string) => `Plan: ${name}`,
    preis: (preis: string) => `Price per plan: ${preis} per month`,
    minuten: (minuten: number) => `Included call minutes: ${String(minuten)} minutes per month`,
    einrichtung: (preis: string) => `Phone number set-up: ${preis}, one-off`,
    datum: (datum: string) => `Date of contract: ${datum}`,
    gutschein: "If you redeemed a voucher, the amount actually charged is shown on your invoice.",
    laufzeit: "The term, renewal and cancellation of the contract are governed by the terms and conditions printed below.",
    zustimmung: "When purchasing you declared:",
    anbieter: "Provider and contact",
  },
} as const;

export function vertragsbestaetigung({ sprache, planSlug, vertragsschlussAt }: VertragsDaten): Mailtext {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) throw new Error(`Tarif ${String(planSlug)} unbekannt`);
  const worte = WORTE[sprache];
  const rechtstexte = RECHTSTEXTE[sprache];
  const text = [
    worte.kopf,
    [
      worte.tarif(plan.name),
      worte.preis(betrag(plan.amountCents, sprache)),
      worte.minuten(plan.includedMinutes),
      worte.einrichtung(betrag(EINRICHTUNG_RUFNUMMER.amountCents, sprache)),
      worte.datum(datumFormat(sprache, false).format(vertragsschlussAt)),
    ].join("\n"),
    worte.gutschein,
    worte.laufzeit,
    `${worte.zustimmung}\n${widerrufZustimmungText(sprache)}`,
    `${worte.anbieter}\n\n${rechtstexte.anbieter}`,
    rechtstexte.agb,
  ].join("\n\n");
  return { subject: worte.subject, text };
}

export const VORLAGEN: Readonly<Record<string, (daten: VertragsDaten) => Mailtext>> = Object.freeze({
  vertrag: vertragsbestaetigung,
});
