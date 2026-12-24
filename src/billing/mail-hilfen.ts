import type { Seitensprache } from "./subscribe.ts";

const ZEITZONE = "Europe/Berlin";
const FORMAT_LOCALE = { de: "de-DE", en: "en-GB" } as const;

export function datumFormat(sprache: Seitensprache, mitUhrzeit: boolean): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(FORMAT_LOCALE[sprache], {
    timeZone: ZEITZONE,
    dateStyle: "medium",
    ...(mitUhrzeit ? { timeStyle: "short" as const } : {}),
  });
}

function kennungText(wert: unknown): string {
  return typeof wert === "string" || typeof wert === "number" ? String(wert) : "";
}

export function fehlerKennung(err: unknown): string {
  const felder = typeof err === "object" && err !== null ? err : {};
  const code = "code" in felder ? felder.code : undefined;
  const name = "name" in felder ? felder.name : undefined;
  return kennungText(code) || kennungText(name) || "error";
}
