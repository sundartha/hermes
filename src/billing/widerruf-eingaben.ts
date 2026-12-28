import { z } from "zod";
import { findPlan } from "../begriffe/eingang.ts";

const NAME_MAX = 120;
const VERTRAG_MAX = 300;
const EMAIL_MAX = 254;
const EMAIL_FORM = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

const einzeilig = (max: number) =>
  z
    .string()
    .transform((text) => text.replace(/[\s\p{Cc}]+/gu, " ").trim())
    .pipe(z.string().min(1).max(max));

export const ERKLAERUNG = z.object({
  name: einzeilig(NAME_MAX),
  vertrag: einzeilig(VERTRAG_MAX),
  email: einzeilig(EMAIL_MAX).pipe(z.string().regex(EMAIL_FORM)),
  sprache: z.enum(["de", "en"]).catch("de"),
});

export const RUECKNAHME = z.object({ schluessel: z.string().min(1) });

const SCHLUESSEL_FORM = /^\d{1,18}\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function zerlegeSchluessel(schluessel: string): { id: string; uuid: string } | null {
  if (!SCHLUESSEL_FORM.test(schluessel)) return null;
  const punkt = schluessel.indexOf(".");
  return { id: schluessel.slice(0, punkt), uuid: schluessel.slice(punkt + 1) };
}

const KUNDENANGABEN_HERKUNFT: readonly string[] = Object.freeze(["https://sundartha.com", "https://www.sundartha.com"]);
const ANTWORT_HERKUNFT: readonly string[] = Object.freeze([
  "https://sundartha.com",
  "https://www.sundartha.com",
  "https://hermes-web-staging.onrender.com",
]);

export function darfAntwortLesen(herkunft: string | undefined): boolean {
  return ANTWORT_HERKUNFT.some((erlaubt) => erlaubt === herkunft);
}

export function darfKundenangabenLesen(herkunft: string | undefined): boolean {
  return KUNDENANGABEN_HERKUNFT.some((erlaubt) => erlaubt === herkunft);
}

const VERTRAG_OHNE_TARIF = "Hermes";

export function vertragsName(planSlug: string | null): string {
  const plan = planSlug ? findPlan(planSlug) : null;
  return plan ? `Hermes ${plan.name}` : VERTRAG_OHNE_TARIF;
}
