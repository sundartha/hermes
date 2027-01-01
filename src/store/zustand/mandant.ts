import type { Standort } from "../../begriffe/eingang.ts";

export const STAMMDATEN_SPALTEN = Object.freeze({
  ownerName: "owner_name",
  firstName: "first_name",
  country: "country",
  timezone: "timezone",
  privateNumber: "private_number",
});

export function standortAus<Wert>(lies: (feld: keyof Standort) => Wert): Record<keyof Standort, Wert> {
  return { country: lies("country"), timezone: lies("timezone") };
}

export const zeitzoneAus = ({ timezone }: Standort): Pick<Standort, "timezone"> => ({ timezone });
