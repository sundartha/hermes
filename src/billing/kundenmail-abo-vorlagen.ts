import { z } from "zod";
import { findPlan } from "../begriffe/plans.ts";
import { datumFormat } from "./cancellation-mail.ts";
import { gestalteKundenmail, type Mailtext } from "./kundenmail-gestaltung.ts";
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
    schluss: "Du kannst jederzeit wieder ein Abo abschließen.",
  },
  en: {
    betreff: "Your subscription has ended",
    vorschau: "Your Hermes contract has ended.",
    titel: "Your subscription has ended.",
    anrede: "Hello,",
    einleitung: "your contract with Hermes has ended. Your assistant no longer makes calls, and nothing more will be charged.",
    vertrag: "Contract",
    beendet: "Ended on",
    schluss: "You can take out a new subscription at any time.",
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
      { art: "absatz", text: worte.anrede },
      { art: "absatz", text: worte.einleitung },
      {
        art: "daten",
        zeilen: [
          [worte.vertrag, plan ? `Hermes ${plan.name}` : "Hermes"],
          [worte.beendet, datumFormat(sprache, false).format(beendetAm)],
        ],
      },
      { art: "absatz", text: worte.schluss },
    ],
  });
}
