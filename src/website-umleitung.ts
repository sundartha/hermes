import { WEBSITE_URL } from "./begriffe/eingang.ts";

const PRODUKTION_URL = "https://app.sundartha.com";

const ZIELPFADE = new Map([
  ["/", "/"],
  ["/de", "/de/"],
  ["/de/", "/de/"],
  ["/impressum", "/impressum/"],
  ["/impressum/", "/impressum/"],
  ["/legal/imprint", "/legal/imprint/"],
  ["/legal/imprint/", "/legal/imprint/"],
]);

export function websiteUmleitung({ publicUrl, adresse }: { publicUrl: string; adresse: string }): string | null {
  if (publicUrl !== PRODUKTION_URL) return null;
  const parameterAb = adresse.indexOf("?");
  const pfad = parameterAb === -1 ? adresse : adresse.slice(0, parameterAb);
  const zielpfad = ZIELPFADE.get(pfad);
  return zielpfad === undefined ? null : WEBSITE_URL + zielpfad + adresse.slice(pfad.length);
}
