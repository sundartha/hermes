import { z } from "zod";
import { findPlan, istHoehererTarif } from "../begriffe/eingang.ts";
import { datumFormat } from "./mail-hilfen.ts";
import { KUNDENBEREICH, absatz, gestalteKundenmail, preiszeile, type Mailtext } from "./kundenmail-gestaltung.ts";
import type { OffeneKundenmail } from "./kundenmail-lauf.ts";

const ENDE_DATEN = z.object({ beendetAm: z.coerce.date() });

const ENDE_WORTE = {
  de: {
    betreff: "Dein Abo ist beendet",
    vorschau: "Dein Vertrag mit Hermes ist zu Ende.",
    titel: "Dein Abo ist beendet.",
    anrede: "Hallo,",
    einleitung: "dein Vertrag mit Hermes ist zu Ende. Dein Assistent führt keine Anrufe mehr, und es wird nichts mehr abgebucht.",
    vertrag: "Vertrag",
    beendet: "Beendet am",
    nummer: "Deine Hermes-Nummer wird freigegeben. Leitest du dein Handy noch auf sie um, schalt die Umleitung jetzt aus: Wähl ##61# oder ändere sie in der Telefon-App.",
    schluss: "Du kannst dich weiter anmelden und wieder ein Abo abschließen. Du bekommst dann eine neue Nummer.",
  },
  en: {
    betreff: "Your subscription has ended",
    vorschau: "Your Hermes contract has ended.",
    titel: "Your subscription has ended.",
    anrede: "Hello,",
    einleitung: "your contract with Hermes has ended. Your assistant no longer makes calls, and nothing more will be charged.",
    vertrag: "Contract",
    beendet: "Ended on",
    nummer: "Your Hermes number is being released. If your phone still forwards calls to it, switch the forwarding off now: dial ##61# or change it in your phone app.",
    schluss: "You can still sign in and take out a new subscription. You will then get a new number.",
  },
} as const;

export function aboEnde({ sprache, planSlug, daten }: OffeneKundenmail): Mailtext {
  const { beendetAm } = ENDE_DATEN.parse(daten);
  const worte = ENDE_WORTE[sprache];
  const plan = planSlug ? findPlan(planSlug) : null;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "marcus",
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          [worte.vertrag, plan ? `Hermes ${plan.name}` : "Hermes"],
          [worte.beendet, datumFormat(sprache, false).format(beendetAm)],
        ],
      },
      absatz(worte.nummer),
      absatz(worte.schluss),
    ],
  });
}

const TARIF_DATEN = z.object({ alterTarif: z.string() });

const TARIF_WORTE = {
  de: {
    betreff: (name: string) => `Du hast jetzt Hermes ${name}`,
    vorschau: "Dein Tarif ist gewechselt.",
    titel: (name: string) => `Du hast jetzt\u00a0${name}.`,
    schild: (bisher: string) => ["ALEXANDER DER GROSSE", `War mit ${bisher} auch nicht lange zufrieden.`] as const,
    anrede: "Hallo,",
    einleitung: "dein Tarif ist gewechselt.",
    bisher: "Bisher",
    jetzt: "Jetzt",
    enthalten: (minuten: number) => ["Enthalten", `${String(minuten)} Gesprächsminuten im Monat`] as const,
    neuerMonat: "Mit dem Wechsel hat ein neuer Abrechnungsmonat begonnen, mit allen Minuten.",
    schluss: "Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.",
    knopf: "Zum Kundenbereich",
  },
  en: {
    betreff: (name: string) => `You're now on Hermes ${name}`,
    vorschau: "Your plan has changed.",
    titel: (name: string) => `You're on\u00a0${name} now.`,
    schild: (bisher: string) => ["ALEXANDER THE GREAT", `Wasn't happy with ${bisher} for long either.`] as const,
    anrede: "Hello,",
    einleitung: "your plan has changed.",
    bisher: "Previous",
    jetzt: "Now",
    enthalten: (minuten: number) => ["Included", `${String(minuten)} call minutes per month`] as const,
    neuerMonat: "A new billing month started with the switch, with all your minutes.",
    schluss: "Everything else in your contract stays the same. The invoice comes separately.",
    knopf: "Go to your account",
  },
} as const;

export function tarifwechsel({ sprache, planSlug, daten }: OffeneKundenmail): Mailtext {
  const { alterTarif } = TARIF_DATEN.parse(daten);
  const neu = planSlug ? findPlan(planSlug) : null;
  if (!neu) throw new Error(`Tarif ${String(planSlug)} unbekannt`);
  const alt = findPlan(alterTarif);
  const worte = TARIF_WORTE[sprache];
  const aufstiegVon = alt && istHoehererTarif(neu.slug, alt.slug) ? alt.name : null;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff(neu.name),
    vorschau: worte.vorschau,
    titel: worte.titel(neu.name),
    bueste: "alexander",
    ...(aufstiegVon && { schild: worte.schild(aufstiegVon) }),
    inhalt: [
      { art: "absatz", text: worte.anrede },
      { art: "absatz", text: worte.einleitung },
      {
        art: "daten",
        zeilen: [
          [worte.bisher, alt ? `Hermes ${alt.name}` : "Hermes"],
          [worte.jetzt, `Hermes ${neu.name}`],
          ...preiszeile(daten, sprache),
          worte.enthalten(neu.includedMinutes),
        ],
      },
      ...(aufstiegVon ? [absatz(worte.neuerMonat)] : []),
      { art: "absatz", text: worte.schluss },
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
    ],
  });
}

const ZAHLUNG_WORTE = {
  de: {
    betreff: "Deine Zahlung hat nicht geklappt",
    vorschau: "Dein Assistent führt keine Anrufe, bis die Zahlung da ist.",
    titel: "Deine Zahlung hat nicht geklappt.",
    anrede: "Hallo,",
    einleitung:
      "wir konnten den Betrag für dein Abo nicht abbuchen. Bis die Zahlung da ist, führt dein Assistent keine Anrufe.",
    tarif: "Tarif",
    schluss: "Sobald die Zahlung eingeht, geht es von selbst weiter.",
    knopf: "Zahlungsmittel prüfen",
  },
  en: {
    betreff: "Your payment didn't go through",
    vorschau: "Your assistant makes no calls until the payment arrives.",
    titel: "Your payment didn't go through.",
    anrede: "Hello,",
    einleitung:
      "we couldn't collect the amount for your subscription. Until the payment arrives, your assistant makes no calls.",
    tarif: "Plan",
    schluss: "As soon as the payment arrives, everything continues automatically.",
    knopf: "Check payment method",
  },
} as const;

export function zahlungsproblem({ sprache, planSlug }: OffeneKundenmail): Mailtext {
  const worte = ZAHLUNG_WORTE[sprache];
  const plan = planSlug ? findPlan(planSlug) : null;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "marcus",
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      { art: "daten", zeilen: [[worte.tarif, plan ? `Hermes ${plan.name}` : "Hermes"]] },
      absatz(worte.schluss),
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
    ],
  });
}

const KUENDIGUNG_DATEN = z.object({ eingang: z.coerce.date(), endetAm: z.coerce.date().nullable() });

const KUENDIGUNG_WORTE = {
  de: {
    betreff: "Bestätigung deiner Kündigung",
    vorschau: "Wir haben deine Kündigung erhalten.",
    titel: "Wir haben deine Kündigung erhalten.",
    anrede: "Hallo,",
    einleitung: "hiermit bestätigen wir den Eingang deiner Kündigung.",
    eingang: "Eingegangen",
    uhrzeit: (zeit: string) => `${zeit} Uhr`,
    vertrag: "Vertrag",
    art: ["Art", "ordentliche Kündigung"] as const,
    endet: "Endet am",
    schluss: "Bis dahin kannst du Hermes unverändert nutzen. Danach wird nichts mehr abgebucht.",
    nummer: "Mit dem Vertragsende geben wir deine Hermes-Nummer frei. Leitest du dein Handy auf sie um, schalt die Umleitung vorher aus: Wähl ##61# oder ändere sie in der Telefon-App.",
  },
  en: {
    betreff: "Confirmation of your cancellation",
    vorschau: "We have received your cancellation.",
    titel: "We have received your cancellation.",
    anrede: "Hello,",
    einleitung: "we hereby confirm receipt of your cancellation.",
    eingang: "Received",
    uhrzeit: (zeit: string) => `${zeit} (Berlin time)`,
    vertrag: "Contract",
    art: ["Type", "ordinary cancellation"] as const,
    endet: "Ends on",
    schluss: "Until then you can use Hermes as before. After that, nothing more will be charged.",
    nummer: "When the contract ends, we release your Hermes number. If your phone forwards calls to it, switch the forwarding off before then: dial ##61# or change it in your phone app.",
  },
} as const;

export function kuendigung({ sprache, planSlug, daten }: OffeneKundenmail): Mailtext {
  const { eingang, endetAm } = KUENDIGUNG_DATEN.parse(daten);
  const worte = KUENDIGUNG_WORTE[sprache];
  const plan = planSlug ? findPlan(planSlug) : null;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "marcus",
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          [worte.eingang, worte.uhrzeit(datumFormat(sprache, true).format(eingang))],
          [worte.vertrag, plan ? `Hermes ${plan.name}` : "Hermes"],
          worte.art,
          ...(endetAm ? [[worte.endet, datumFormat(sprache, false).format(endetAm)] as const] : []),
        ],
      },
      absatz(worte.schluss),
      absatz(worte.nummer),
    ],
  });
}

const RUECKNAHME_DATEN = z.object({ naechsteAbbuchung: z.coerce.date().nullable() });

const RUECKNAHME_WORTE = {
  de: {
    betreff: "Deine Kündigung ist zurückgenommen",
    vorschau: "Dein Abo läuft weiter.",
    titel: "Schön, dass du bleibst.",
    schild: ["APHRODITE", "Glaubt an zweite Chancen."],
    anrede: "Hallo,",
    einleitung: "deine Kündigung ist zurückgenommen. Dein Abo läuft weiter wie bisher.",
    tarif: "Tarif",
    abbuchung: "Nächste Abbuchung",
  },
  en: {
    betreff: "Your cancellation has been withdrawn",
    vorschau: "Your subscription continues.",
    titel: "Glad you're staying.",
    schild: ["APHRODITE", "Believes in second chances."],
    anrede: "Hello,",
    einleitung: "your cancellation has been withdrawn. Your subscription continues as before.",
    tarif: "Plan",
    abbuchung: "Next payment",
  },
} as const;

export function ruecknahme({ sprache, planSlug, daten }: OffeneKundenmail): Mailtext {
  const { naechsteAbbuchung } = RUECKNAHME_DATEN.parse(daten);
  const worte = RUECKNAHME_WORTE[sprache];
  const plan = planSlug ? findPlan(planSlug) : null;
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff,
    vorschau: worte.vorschau,
    titel: worte.titel,
    bueste: "aphrodite",
    schild: worte.schild,
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          [worte.tarif, plan ? `Hermes ${plan.name}` : "Hermes"],
          ...preiszeile(daten, sprache),
          ...(naechsteAbbuchung ? [[worte.abbuchung, datumFormat(sprache, false).format(naechsteAbbuchung)] as const] : []),
        ],
      },
    ],
  });
}
