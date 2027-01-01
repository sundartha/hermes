import { z } from "zod";
import { datumFormat } from "./mail-hilfen.ts";
import { KUNDENBEREICH, absatz, betrag, gestalteKundenmail, type Mailtext } from "./kundenmail-gestaltung.ts";
import { hinweisAufRechtsanhang, rechtsanhang } from "./kundenmail-rechtsanhang.ts";
import type { OffeneKundenmail } from "./kundenmail-ablage.ts";

const PAKET_DATEN = z.object({
  minuten: z.number().int().positive(),
  preisCents: z.number().int().positive(),
  gueltigBis: z.string().pipe(z.coerce.date()),
});

const WORTE = {
  de: {
    betreff: (minuten: number) => `Deine Bestellbestätigung: ${String(minuten)} Minuten für Hermes`,
    vorschau: "Deine zusätzlichen Gesprächsminuten sind freigeschaltet.",
    titel: (minuten: number) => `${String(minuten)} Minuten mehr.`,
    schild: ["NAPOLEON BONAPARTE", "Hätte in Waterloo auch gern Zeit dazugebucht."],
    anrede: "Hallo,",
    einleitung: "danke für deine Bestellung. Deine zusätzlichen Gesprächsminuten sind freigeschaltet. Heb die E-Mail gut auf.",
    paket: (minuten: number) => ["Bestellt", `${String(minuten)} Gesprächsminuten`] as const,
    datum: (datum: string) => ["Bestellt am", datum] as const,
    preis: (preis: string) => ["Preis", `${preis} inkl. MwSt.`] as const,
    zahlung: ["Zahlung", "einmalig, verlängert sich nicht"],
    gueltig: (datum: string) => ["Gültig bis", datum] as const,
    schluss: "Die Minuten gelten für deinen laufenden Abrechnungsmonat und verfallen danach. An deinem Abo ändert sich nichts.",
    knopf: "Zum Kundenbereich",
  },
  en: {
    betreff: (minuten: number) => `Your order confirmation: ${String(minuten)} minutes for Hermes`,
    vorschau: "Your extra call minutes are ready to use.",
    titel: (minuten: number) => `${String(minuten)} more minutes.`,
    schild: ["NAPOLEON BONAPARTE", "Could have used extra time at Waterloo."],
    anrede: "Hello,",
    einleitung: "thank you for your order. Your extra call minutes are ready to use. Please keep this email.",
    paket: (minuten: number) => ["Ordered", `${String(minuten)} call minutes`] as const,
    datum: (datum: string) => ["Order date", datum] as const,
    preis: (preis: string) => ["Price", `${preis} incl. VAT`] as const,
    zahlung: ["Payment", "one-off, does not renew"],
    gueltig: (datum: string) => ["Valid until", datum] as const,
    schluss: "The minutes are for your current billing month and expire afterwards. Your subscription stays the same.",
    knopf: "Go to your account",
  },
} as const;

export function minutenpaket({ sprache, vertragsschlussAt, daten }: OffeneKundenmail): Mailtext {
  const { minuten, preisCents, gueltigBis } = PAKET_DATEN.parse(daten);
  const worte = WORTE[sprache];
  const datum = datumFormat(sprache, false);
  return gestalteKundenmail({
    sprache,
    betreff: worte.betreff(minuten),
    vorschau: worte.vorschau,
    titel: worte.titel(minuten),
    bueste: "napoleon",
    schild: worte.schild,
    inhalt: [
      absatz(worte.anrede),
      absatz(worte.einleitung),
      {
        art: "daten",
        zeilen: [
          worte.paket(minuten),
          worte.datum(datum.format(vertragsschlussAt)),
          worte.preis(betrag(preisCents, sprache)),
          worte.zahlung,
          worte.gueltig(datum.format(gueltigBis)),
        ],
      },
      absatz(worte.schluss),
      { art: "knopf", text: worte.knopf, ziel: KUNDENBEREICH },
      hinweisAufRechtsanhang(sprache),
    ],
    anhang: rechtsanhang(sprache),
  });
}
