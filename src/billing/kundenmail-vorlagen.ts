import { z } from "zod";
import { KONTAKT_ADRESSE, EINRICHTUNG_RUFNUMMER, findPlan } from "../begriffe/eingang.ts";
import { datumFormat } from "./mail-hilfen.ts";
import { aboEnde, kuendigung, ruecknahme, tarifwechsel, zahlungsproblem } from "./kundenmail-abo-vorlagen.ts";
import { KUNDENBEREICH, absatz, betrag, enthaltenzeile, gestalteKundenmail, preiszeile, type Mailtext, type Sprache } from "./kundenmail-gestaltung.ts";
import { minutenpaket } from "./kundenmail-minutenpaket.ts";
import { hinweisAufRechtsanhang, rechtsanhang } from "./kundenmail-rechtsanhang.ts";
import type { OffeneKundenmail } from "./kundenmail-lauf.ts";

interface VertragsDaten {
  sprache: Sprache;
  planSlug: string | null;
  vertragsschlussAt: Date;
  daten: Record<string, unknown>;
}

const WORTE = {
  de: {
    betreff: "Deine Bestellbestätigung für Hermes",
    vorschau: "Dein Abo läuft. Hier ist alles, was wir vereinbart haben.",
    titel: "Dein Vertrag mit Hermes.",
    schild: ["SOKRATES", "Wusste, dass er nichts weiß. Las deshalb auch die AGB."],
    anrede: "Hallo,",
    einleitung: "danke für deine Bestellung. Dein Abo läuft, und hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.",
    tarif: (name: string) => ["Tarif", `Hermes ${name}`] as const,
    datum: (datum: string) => ["Vertragsschluss", datum] as const,
    einrichtung: (preis: string) => ["Einrichtung, einmalig", preis] as const,
    heute: (summe: string) => ["Heute bezahlt", summe] as const,
    rufnummer: (anzahl: number) => `${String(anzahl)} Rufnummer`,
    laufzeit: ["Laufzeit", "1 Monat, verlängert sich monatlich"],
    kuendigen: ["Kündigen", "jederzeit zum Ende des Zeitraums"],
    gutschein: "Alle Preise inklusive Mehrwertsteuer. Hast du einen Gutschein eingelöst, steht der tatsächlich abgebuchte Betrag auf deiner Rechnung.",
    knopf: "Zum Kundenbereich",
  },
  en: {
    betreff: "Your Hermes order confirmation",
    vorschau: "Your subscription is running. Here is everything we agreed.",
    titel: "Your Hermes contract.",
    schild: ["SOCRATES", "Knew that he knew nothing. So he read the terms."],
    anrede: "Hello,",
    einleitung: "thank you for your order. Your subscription is running, and here is everything we agreed. Please keep this email.",
    tarif: (name: string) => ["Plan", `Hermes ${name}`] as const,
    datum: (datum: string) => ["Date of contract", datum] as const,
    einrichtung: (preis: string) => ["Set-up, one-off", preis] as const,
    heute: (summe: string) => ["Paid today", summe] as const,
    rufnummer: (anzahl: number) => `${String(anzahl)} phone number`,
    laufzeit: ["Term", "1 month, renews monthly"],
    kuendigen: ["Cancellation", "any time, effective at the end of the billing period"],
    gutschein: "All prices include VAT. If you redeemed a voucher, the amount actually charged is shown on your invoice.",
    knopf: "Go to your account",
  },
} as const;

const CENT = z.number().int();
const CENT_ODER_LEER = CENT.nullish().catch(null);
const KAUF_DATEN = z.object({ einrichtungCents: CENT_ODER_LEER, heuteCents: CENT_ODER_LEER });

function kaufzeilen(daten: Record<string, unknown>, sprache: Sprache): readonly (readonly [string, string])[] {
  const { einrichtungCents, heuteCents } = KAUF_DATEN.parse(daten);
  const { einrichtung, heute } = WORTE[sprache];
  const einmalig = einrichtung(betrag(einrichtungCents ?? EINRICHTUNG_RUFNUMMER.amountCents, sprache));
  return heuteCents == null ? [einmalig] : [einmalig, heute(betrag(heuteCents, sprache))];
}

export function vertragsbestaetigung({ sprache, planSlug, vertragsschlussAt, daten }: VertragsDaten): Mailtext {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) throw new Error(`Tarif ${String(planSlug)} unbekannt`);
  const worte = WORTE[sprache];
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
          ...preiszeile(daten, sprache),
          ...kaufzeilen(daten, sprache),
          ...enthaltenzeile({ plan, daten }, sprache, [worte.rufnummer(plan.numberCount)]),
          worte.laufzeit,
          worte.kuendigen,
        ],
      },
      absatz(worte.gutschein),
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
      hinweisAufRechtsanhang(sprache),
    ],
    anhang: rechtsanhang(sprache),
  });
}

const WILLKOMMEN_WORTE = {
  de: {
    betreff: "Willkommen bei Hermes",
    vorschau: "Dein Konto ist angelegt.",
    titel: "Willkommen bei Hermes.",
    schild: ["GAIUS JULIUS CAESAR", "Geht seit 2026 nicht mehr selbst ans Telefon."],
    anrede: "Hallo,",
    einleitung: "dein Konto ist angelegt. Jetzt fehlt nur noch der Tarif, dann bekommt dein Assistent seine eigene Telefonnummer.",
    knopf: "Tarif wählen",
    hinweis: `Du hast dich nicht angemeldet? Dann schreib uns an ${KONTAKT_ADRESSE}.`,
  },
  en: {
    betreff: "Welcome to Hermes",
    vorschau: "Your account is set up.",
    titel: "Welcome to Hermes.",
    schild: ["GAIUS JULIUS CAESAR", "Hasn't answered his own phone since 2026."],
    anrede: "Hello,",
    einleitung: "your account is set up. All that's missing now is a plan, then your assistant gets its own phone number.",
    knopf: "Choose a plan",
    hinweis: `You didn't sign up? Then write to us at ${KONTAKT_ADRESSE}.`,
  },
} as const;

function willkommen({ sprache }: OffeneKundenmail): Mailtext {
  const worte = WILLKOMMEN_WORTE[sprache];
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "caesar",
    schild: worte.schild,
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
      absatz(worte.hinweis),
    ],
  });
}

export const VORLAGEN: Readonly<Record<string, (zeile: OffeneKundenmail) => Mailtext>> = Object.freeze({
  vertrag: vertragsbestaetigung,
  minutenpaket,
  abo_ende: aboEnde,
  tarifwechsel,
  zahlungsproblem,
  kuendigung,
  ruecknahme,
  willkommen,
});
