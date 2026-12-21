import { alarmEingangArt } from "../konfiguration/betterstack-alarm.ts";

export const MELDEZEILE_MAX_ZEICHEN = 1000;

interface VorfallEingabe {
  adresse: string;
  schluessel: string;
  status: string;
  meldezeile: string;
}

function slackMaskiert(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function vorfallKoerper({ adresse, schluessel, status, meldezeile }: VorfallEingabe): object {
  const gekuerzt = meldezeile.slice(0, MELDEZEILE_MAX_ZEICHEN);
  if (alarmEingangArt(adresse) !== "slack") return { incident: { id: schluessel, status }, text: gekuerzt };
  const vorsatz = status === "resolved" ? "Behoben" : "Alarm";
  return { text: `${vorsatz} ${slackMaskiert(schluessel)}: ${slackMaskiert(gekuerzt)}` };
}
