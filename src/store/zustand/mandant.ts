import type { Standort } from "../../begriffe/eingang.ts";

export function standortAus(lies: (feld: keyof Standort) => string | null): Standort {
  return { country: lies("country"), timezone: lies("timezone") };
}
