import { NUMBER_DISPLAY_STATUS } from "../begriffe/nummern.ts";
import { spracheVon } from "./sprache.ts";

const SAETZE = Object.freeze({
  de: {
    wirdEingerichtet: "Deine Nummer wird eingerichtet.",
    gescheitert: "Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.",
  },
  en: {
    wirdEingerichtet: "Your number is being set up.",
    gescheitert: "We couldn't set up your number. We're on it and will get back to you.",
  },
});

export function nummerStatusText(sprache: string | null | undefined, numberStatus: string): string {
  const saetze = spracheVon(sprache) === "de" ? SAETZE.de : SAETZE.en;
  if (numberStatus === NUMBER_DISPLAY_STATUS.PROVISIONING || numberStatus === NUMBER_DISPLAY_STATUS.REQUESTED)
    return saetze.wirdEingerichtet;
  if (numberStatus === NUMBER_DISPLAY_STATUS.FAILED) return saetze.gescheitert;
  return "";
}
